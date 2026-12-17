import { generateKeyPairSync, randomUUID } from "node:crypto";
import { driveFolderCreations, driveFolderLinks, encrypt, instanceSettings, milestones, projects } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMilestoneFolder, type DriveCreationVia, type RecordFolderCreated } from "./drive-folder-create.js";
import { resetServiceAccountTokenCache } from "./google-service-account.js";

/**
 * Sviluppo prodotti, fetta 5, task 6: la creazione della cartella di un
 * traguardo (D3, D9, D10, D11), contro un Drive finto che tiene le cartelle.
 */

const KEY = Buffer.alloc(32, 41);
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA = JSON.stringify({ type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM });
const PARENT = "1PaReNtFoLdErIdXyZ0123";

type Folder = { id: string; name: string; parent: string; props: Record<string, string>; trashed?: boolean };
let drive: Map<string, Folder>;
let creates = 0;
let failCreateAfter: number | null = null;
let parentMeta: Record<string, unknown> | null = {};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const google: FetchImpl = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "at", expires_in: 3600 });
  if ((init?.method ?? "GET") === "POST") {
    if (failCreateAfter !== null && creates >= failCreateAfter) return json({ error: { code: 500, message: "backend" } }, 500);
    creates += 1;
    const body = JSON.parse(String(init!.body)) as { name: string; parents: string[]; appProperties?: Record<string, string> };
    const f: Folder = { id: `g-${creates}-${randomUUID().slice(0, 6)}`, name: body.name, parent: body.parents[0]!, props: body.appProperties ?? {} };
    drive.set(f.id, f);
    return json({ id: f.id, name: f.name });
  }
  const last = decodeURIComponent(url.pathname.split("/").pop()!);
  if (last !== "files") {
    if (last !== PARENT || parentMeta === null) return json({ error: { code: 404 } }, 404);
    return json({ id: PARENT, name: "Prodotti", mimeType: "application/vnd.google-apps.folder", driveId: "d1", capabilities: { canAddChildren: true }, ...parentMeta });
  }
  const q = url.searchParams.get("q")!;
  const parent = /'([^']+)' in parents/.exec(q)![1]!;
  const prop = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(q);
  const files = [...drive.values()].filter((f) => f.parent === parent && !f.trashed && (!prop || f.props[prop[1]!] === prop[2]));
  return json({ files: files.map((f) => ({ id: f.id, name: f.name, mimeType: "application/vnd.google-apps.folder" })) });
};

let t: TestDb;
let projectId: string;
const recorded: { via: DriveCreationVia; name: string }[] = [];
let recordFails = 0;
const record: RecordFolderCreated = async (_tx, e) => {
  if (recordFails > 0) {
    recordFails -= 1;
    throw new Error("il worker è morto fra Google e la transazione");
  }
  recorded.push({ via: e.via, name: e.folder.name });
};

beforeAll(async () => {
  t = await startTestDb();
  const code = `D${randomUUID().slice(0, 3).toUpperCase()}`;
  projectId = (await t.db.insert(projects).values({ name: "Prodotti", code, slug: `s-${randomUUID()}`, ingestionKey: randomUUID(), driveParentFolderId: PARENT, driveParentFolderName: "Prodotti", driveSubfolderTemplate: ["Analisi", "Documenti", "Offerte"] }).returning())[0]!.id;
  const sa = { googleSaKeyEncrypted: encrypt(SA, KEY), googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() };
  await t.db.insert(instanceSettings).values({ id: 1, ...sa }).onConflictDoUpdate({ target: instanceSettings.id, set: sa });
}, 120_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(() => {
  drive = new Map();
  creates = 0;
  failCreateAfter = null;
  parentMeta = {};
  recorded.length = 0;
  recordFails = 0;
  resetServiceAccountTokenCache();
});

const milestone = async (name = `Lancio ${randomUUID().slice(0, 4)}`) => (await t.db.insert(milestones).values({ projectId, name }).returning())[0]!;
const create = (milestoneId: string, over: { via?: DriveCreationVia; key?: string } = {}) =>
  createMilestoneFolder({ db: t.db, encryptionKey: KEY, fetchImpl: google }, { projectId, milestoneId, requestedBy: null, via: over.via ?? "button", idempotencyKey: over.key ?? randomUUID(), record });
const childrenOf = (id: string) => [...drive.values()].filter((f) => f.parent === id).map((f) => f.name).sort();

describe("createMilestoneFolder", () => {
  it("crea la cartella col nome del traguardo, le sottocartelle del modello, la collega e la scrive nel registro", async () => {
    const m = await milestone("Lancio primavera");
    const r = await create(m.id, { via: "api" });
    expect(r).toMatchObject({ ok: true, existing: false, folder: { name: "Lancio primavera" } });
    if (!r.ok) return;
    expect(childrenOf(PARENT)).toEqual(["Lancio primavera"]);
    expect(childrenOf(r.folder.googleFolderId)).toEqual(["Analisi", "Documenti", "Offerte"]);
    expect(drive.get(r.folder.googleFolderId)!.props).toMatchObject({ stubwiseMilestone: m.id });
    const [link] = await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, r.folder.linkId));
    expect(link).toMatchObject({ milestoneId: m.id, viaServiceAccount: true, accountId: null });
    expect(link!.syncRequestedAt).not.toBeNull();
    expect(recorded).toEqual([{ via: "api", name: "Lancio primavera" }]);
    const [c] = await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id));
    expect(c).toMatchObject({ status: "done", via: "api", folderLinkId: link!.id, googleFolderId: r.folder.googleFolderId });
  });

  it("un traguardo che ha già la cartella la restituisce, senza toccare Google (S5)", async () => {
    const m = await milestone();
    const first = await create(m.id);
    const callsBefore = creates;
    const again = await create(m.id);
    expect(again).toMatchObject({ ok: true, existing: true });
    expect(again.ok && first.ok && again.folder.linkId === first.folder.linkId).toBe(true);
    expect(creates).toBe(callsBefore);
  });

  it("RIPRESA: morto fra Google e la transazione, il tentativo rifatto ritrova la cartella e non ne crea una seconda", async () => {
    const m = await milestone();
    recordFails = 1;
    await expect(create(m.id, { key: "k-1" })).rejects.toThrow();
    expect(childrenOf(PARENT)).toHaveLength(1);
    const r = await create(m.id, { key: "k-1" });
    expect(r).toMatchObject({ ok: true, existing: false });
    expect(childrenOf(PARENT)).toHaveLength(1);
    expect(r.ok && childrenOf(r.folder.googleFolderId)).toEqual(["Analisi", "Documenti", "Offerte"]);
  });

  it("RIPRESA: Google cade a metà delle sottocartelle; un'altra richiesta (il bottone dopo l'automazione) completa senza doppioni", async () => {
    const m = await milestone();
    failCreateAfter = 2; // la cartella e «Analisi», poi un errore
    expect(await create(m.id, { via: "automation", key: "eff-1" })).toEqual({ ok: false, error: "google_failed" });
    failCreateAfter = null;
    const r = await create(m.id, { via: "button", key: "btn-1" });
    expect(r).toMatchObject({ ok: true });
    expect(childrenOf(PARENT)).toHaveLength(1);
    expect(r.ok && childrenOf(r.folder.googleFolderId)).toEqual(["Analisi", "Documenti", "Offerte"]);
    const rows = await t.db.select({ status: driveFolderCreations.status, error: driveFolderCreations.error }).from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id));
    expect(rows.map((x) => x.status).sort()).toEqual(["done", "failed"]);
  });

  it("richieste insieme per lo stesso traguardo: una cartella sola e un link solo (le altre trovano la creazione in corso o la cartella fatta)", async () => {
    const m = await milestone();
    const results = await Promise.all([create(m.id), create(m.id), create(m.id)]);
    for (const r of results) expect(r.ok ? "ok" : r.error).toMatch(/^(ok|creation_in_progress|milestone_has_folder)$/);
    expect(results.filter((r) => r.ok && !r.existing)).toHaveLength(1);
    expect(childrenOf(PARENT)).toHaveLength(1);
    expect(await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, m.id))).toHaveLength(1);
  });

  it.each([
    ["la madre sparita", null, "parent_missing"],
    ["la madre fuori da un Drive condiviso", { driveId: undefined }, "parent_not_shared_drive"],
    ["senza permesso di aggiungere", { capabilities: { canAddChildren: false } }, "parent_unreachable"],
  ] as const)("D9: %s → %s, nessuna cartella né link, la riga fallita col motivo", async (_, meta, error) => {
    parentMeta = meta as Record<string, unknown> | null;
    const m = await milestone();
    expect(await create(m.id)).toEqual({ ok: false, error });
    expect(drive.size).toBe(0);
    expect(await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, m.id))).toEqual([]);
    expect((await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id)))[0]).toMatchObject({ status: "failed", error });
  });

  it("senza service account: `service_account_missing`; senza madre: `parent_not_set`; un traguardo di un altro progetto: `milestone_not_found`", async () => {
    const m = await milestone();
    await t.db.update(instanceSettings).set({ googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null });
    expect(await create(m.id)).toEqual({ ok: false, error: "service_account_missing" });
    await t.db.update(instanceSettings).set({ googleSaKeyEncrypted: encrypt(SA, KEY), googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() });
    await t.db.update(projects).set({ driveParentFolderId: null }).where(eq(projects.id, projectId));
    expect(await create(m.id)).toEqual({ ok: false, error: "parent_not_set" });
    await t.db.update(projects).set({ driveParentFolderId: PARENT }).where(eq(projects.id, projectId));
    expect(await create(randomUUID())).toEqual({ ok: false, error: "milestone_not_found" });
  });

  it("una cartella legata a mano nel frattempo: `milestone_has_folder`, e quella su Google resta", async () => {
    const m = await milestone();
    let linkedMeanwhile = false;
    const recordAndRace: RecordFolderCreated = async () => {
      if (!linkedMeanwhile) {
        linkedMeanwhile = true;
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
    };
    const r = await createMilestoneFolder({ db: t.db, encryptionKey: KEY, fetchImpl: google }, { projectId, milestoneId: m.id, requestedBy: null, via: "button", idempotencyKey: randomUUID(), record: recordAndRace });
    expect(r).toEqual({ ok: false, error: "milestone_has_folder" });
    expect(childrenOf(PARENT)).toHaveLength(1);
  });
});
