import { generateKeyPairSync, randomUUID } from "node:crypto";
import { changeLog, driveFolderCreations, driveFolderLinks, encrypt, instanceSettings, milestones, projects, users } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMilestoneFolder, recordFolderCreatedByAutomation, type DriveCreationVia, type RecordFolderCreated } from "./drive-folder-create.js";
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
let parentMeta: Record<string, unknown> | number | null = {};
let googleCalls = 0;
/** Chiamata dentro la POST di creazione (per simulare ciò che succede mentre Google lavora). */
let onCreate: (() => Promise<void>) | null = null;
/** Chiamata a OGNI POST di creazione, col nome della cartella. */
let onPost: ((name: string) => Promise<void>) | null = null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const google: FetchImpl = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "at", expires_in: 3600 });
  googleCalls += 1;
  if ((init?.method ?? "GET") === "POST") {
    if (onCreate) {
      const hook = onCreate;
      onCreate = null;
      await hook();
    }
    if (onPost) await onPost((JSON.parse(String(init!.body)) as { name: string }).name);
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
    if (typeof parentMeta === "number") return json({ error: { code: parentMeta } }, parentMeta);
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
  googleCalls = 0;
  onCreate = null;
  onPost = null;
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
    const rows = await t.db.select({ status: driveFolderCreations.status, error: driveFolderCreations.error, ids: driveFolderCreations.googleSubfolderIds }).from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id));
    expect(rows.map((x) => x.status).sort()).toEqual(["done", "failed"]);
    // Le sottocartelle registrate sono TUTTE, anche «Analisi» ritrovata dalla ripresa (review della #228).
    const subs = [...drive.values()].filter((f) => r.ok && f.parent === r.folder.googleFolderId).map((f) => f.id).sort();
    expect([...rows.find((x) => x.status === "done")!.ids].sort()).toEqual(subs);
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

  it("una cartella legata nel frattempo al traguardo: `milestone_has_folder` dal VINCOLO vero, e quella su Google resta", async () => {
    const m = await milestone();
    const race: RecordFolderCreated = async (tx) => {
      // Un'altra riga per lo stesso traguardo nella stessa transazione: viola `drive_folder_links_milestone_idx`.
      await tx.insert(driveFolderLinks).values({ projectId, googleFolderId: `other-${randomUUID()}`, name: "Altra", milestoneId: m.id });
    };
    const r = await createMilestoneFolder({ db: t.db, encryptionKey: KEY, fetchImpl: google }, { projectId, milestoneId: m.id, requestedBy: null, via: "button", idempotencyKey: randomUUID(), record: race });
    expect(r).toEqual({ ok: false, error: "milestone_has_folder" });
    expect(childrenOf(PARENT)).toHaveLength(1);
    expect((await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id)))[0]).toMatchObject({ status: "failed", error: "milestone_has_folder" });
  });

  // --- Review della #228 ---------------------------------------------------

  it("1: Google cade nel controllo della madre; il bottone riprova con una chiave DIVERSA e riesce (nessuna `pending` orfana)", async () => {
    const m = await milestone();
    parentMeta = 503;
    expect(await create(m.id, { key: "btn-a" })).toEqual({ ok: false, error: "google_failed" });
    expect((await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id)))[0]).toMatchObject({ status: "failed" });
    parentMeta = {};
    expect(await create(m.id, { key: "btn-b" })).toMatchObject({ ok: true, existing: false });
  });

  it("1: un errore inatteso porta la riga a `failed`; una `pending` col battito fermo da più di 2 minuti si riprende", async () => {
    const m = await milestone();
    recordFails = 1;
    await expect(create(m.id, { key: "k-x" })).rejects.toThrow();
    expect((await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.idempotencyKey, "k-x")))[0]).toMatchObject({ status: "failed" });
    const m2 = await milestone();
    await t.db.insert(driveFolderCreations).values({ projectId, milestoneId: m2.id, via: "button", idempotencyKey: `dead-${randomUUID()}`, heartbeatAt: new Date(Date.now() - 3 * 60_000) });
    expect(await create(m2.id)).toMatchObject({ ok: true });
    const fresh = await milestone();
    await t.db.insert(driveFolderCreations).values({ projectId, milestoneId: fresh.id, via: "button", idempotencyKey: `live-${randomUUID()}` });
    expect(await create(fresh.id)).toEqual({ ok: false, error: "creation_in_progress" });
  });

  it("2: la cartella creata e poi slegata si ritrova e si RI-LEGA, senza crearne un'altra né un 409", async () => {
    const m = await milestone();
    const first = await create(m.id);
    if (!first.ok) throw new Error("creazione");
    await t.db.update(driveFolderLinks).set({ milestoneId: null }).where(eq(driveFolderLinks.id, first.folder.linkId));
    const before = creates;
    const again = await create(m.id);
    expect(again).toMatchObject({ ok: true, existing: false, folder: { linkId: first.folder.linkId } });
    expect(creates).toBe(before);
  });

  it("2: la cartella spostata su un ALTRO traguardo non gli si toglie: se ne crea una nuova", async () => {
    const m = await milestone();
    const other = await milestone();
    const first = await create(m.id);
    if (!first.ok) throw new Error("creazione");
    await t.db.update(driveFolderLinks).set({ milestoneId: other.id }).where(eq(driveFolderLinks.id, first.folder.linkId));
    const again = await create(m.id);
    expect(again).toMatchObject({ ok: true, existing: false });
    if (!again.ok) return;
    expect(again.folder.googleFolderId).not.toBe(first.folder.googleFolderId);
    expect((await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, first.folder.linkId)))[0]!.milestoneId).toBe(other.id);
  });

  it("3: un id che non è un uuid è `milestone_not_found`, senza toccare il DB né Google", async () => {
    expect(await create("")).toEqual({ ok: false, error: "milestone_not_found" });
    expect(await create("il traguardo di primavera")).toEqual({ ok: false, error: "milestone_not_found" });
    expect(googleCalls).toBe(0);
  });

  it("4 (verifica): una chiave `done` col link slegato non vale più: si rifà il percorso e si RI-LEGA, senza `creation_in_progress`", async () => {
    const m = await milestone();
    const first = await create(m.id, { key: "k-done" });
    if (!first.ok) throw new Error("creazione");
    await t.db.update(driveFolderLinks).set({ milestoneId: null }).where(eq(driveFolderLinks.id, first.folder.linkId));
    const before = creates;
    expect(await create(m.id, { key: "k-done" })).toMatchObject({ ok: true, folder: { linkId: first.folder.linkId } });
    expect(creates).toBe(before);
    expect((await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, first.folder.linkId)))[0]!.milestoneId).toBe(m.id);
  });

  it("4 (verifica): una chiave `done` col link passato a un ALTRO traguardo non ne ridà la cartella: se ne crea una nuova", async () => {
    const m = await milestone();
    const other = await milestone();
    const first = await create(m.id, { key: "k-moved" });
    if (!first.ok) throw new Error("creazione");
    await t.db.update(driveFolderLinks).set({ milestoneId: other.id }).where(eq(driveFolderLinks.id, first.folder.linkId));
    const again = await create(m.id, { key: "k-moved" });
    expect(again).toMatchObject({ ok: true, existing: false });
    expect(again.ok && again.folder.linkId).not.toBe(first.folder.linkId);
  });

  it("2 (verifica): una creazione lenta col battito fresco non si riprende; un'altra richiesta trova la creazione in corso", async () => {
    const m = await milestone();
    let concurrent: Awaited<ReturnType<typeof create>> | null = null;
    onCreate = async () => {
      concurrent = await create(m.id, { key: "other" });
    };
    expect(await create(m.id, { key: "slow" })).toMatchObject({ ok: true, existing: false });
    expect(concurrent).toEqual({ ok: false, error: "creation_in_progress" });
    expect(childrenOf(PARENT)).toHaveLength(1);
  });

  it("2 (verifica): una creazione chiusa come abbandonata mentre lavorava non scrive il link né il registro", async () => {
    const m = await milestone();
    onCreate = async () => {
      await t.db.update(driveFolderCreations).set({ status: "failed", error: "stale" }).where(eq(driveFolderCreations.idempotencyKey, "lost"));
    };
    expect(await create(m.id, { key: "lost" })).toEqual({ ok: false, error: "creation_in_progress" });
    expect(await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, m.id))).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it("3 (verifica): la stessa chiave non riprende una pending viva", async () => {
    const m = await milestone();
    await t.db.insert(driveFolderCreations).values({ projectId, milestoneId: m.id, via: "button", idempotencyKey: "alive" });
    expect(await create(m.id, { key: "alive" })).toEqual({ ok: false, error: "creation_in_progress" });
    expect(googleCalls).toBe(0);
  });

  it("6 (verifica): la violazione di `drive_folder_links_project_folder_idx` NON diventa `milestone_has_folder`", async () => {
    const m = await milestone();
    const dup: RecordFolderCreated = async (tx, e) => {
      await tx.insert(driveFolderLinks).values({ projectId, googleFolderId: e.folder.googleFolderId, name: "Doppia" });
    };
    await expect(
      createMilestoneFolder({ db: t.db, encryptionKey: KEY, fetchImpl: google }, { projectId, milestoneId: m.id, requestedBy: null, via: "button", idempotencyKey: randomUUID(), record: dup }),
    ).rejects.toThrow();
    expect((await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m.id)))[0]).toMatchObject({ status: "failed" });
  });


  it("7: il traguardo eliminato mentre Google crea: `milestone_not_found`, e la cartella resta su Google", async () => {
    const m = await milestone();
    onCreate = async () => {
      await t.db.delete(milestones).where(eq(milestones.id, m.id));
    };
    expect(await create(m.id)).toEqual({ ok: false, error: "milestone_not_found" });
    expect(childrenOf(PARENT)).toHaveLength(1);
  });

  it("15: una cartella collegata a mano già sul traguardo esce col suo `viaServiceAccount` vero", async () => {
    const m = await milestone();
    await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `manual-${randomUUID()}`, name: "A mano", milestoneId: m.id });
    expect(await create(m.id)).toMatchObject({ ok: true, existing: true, folder: { viaServiceAccount: false, name: "A mano" } });
  });

});

describe("ultimo giro della verifica della #228", () => {
  it("2: il battito avanza durante le sottocartelle; una seconda richiesta a metà creazione, dopo «due minuti», riceve `creation_in_progress`", async () => {
    const m = await milestone();
    let second: Awaited<ReturnType<typeof create>> | null = null;
    onPost = async (name) => {
      // Durante «Analisi» il tempo «passa»: il battito torna indietro di 3 minuti…
      if (name === "Analisi") await t.db.update(driveFolderCreations).set({ heartbeatAt: new Date(Date.now() - 3 * 60_000) }).where(eq(driveFolderCreations.idempotencyKey, "beating"));
      // …e il battito dopo «Analisi» lo rinfresca: durante «Documenti» la creazione è viva.
      if (name === "Documenti" && !second) second = await create(m.id, { key: "intruder" });
    };
    expect(await create(m.id, { key: "beating" })).toMatchObject({ ok: true, existing: false });
    expect(second).toEqual({ ok: false, error: "creation_in_progress" });
    expect(childrenOf(PARENT)).toHaveLength(1);
  });

  it("4: una creazione che trova il traguardo già legato dalla vincente risponde `existing` con quella; la sua cartella resta su Google", async () => {
    const m = await milestone();
    onCreate = async () => {
      await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `winner-${randomUUID()}`, name: "Vincente", milestoneId: m.id });
    };
    expect(await create(m.id)).toMatchObject({ ok: true, existing: true, folder: { name: "Vincente" } });
    expect(childrenOf(PARENT)).toHaveLength(1);
  });
});

describe("recordFolderCreatedByAutomation (review della #228, 7)", () => {
  const entry = async (isApiKey: boolean, isAgent: boolean, milestoneName: string) => {
    // L'utente agente è uno per istanza (Claude, già nel DB): si usa quello.
    const [u] = isAgent
      ? await t.db.select().from(users).where(eq(users.isAgent, true))
      : await t.db.insert(users).values({ email: `o-${randomUUID()}@x.test`, passwordHash: "x", role: "member", isApiKey }).returning();
    const linkId = randomUUID();
    await t.db.transaction((tx) =>
      recordFolderCreatedByAutomation(u!.id)(tx as unknown as typeof t.db, {
        projectId,
        folder: { linkId, googleFolderId: "g", name: "C", url: "u", viaServiceAccount: true },
        milestone: { id: randomUUID(), name: milestoneName },
        via: "automation",
      }),
    );
    return (await t.db.select().from(changeLog).where(eq(changeLog.subjectId, linkId)))[0]!;
  };

  it("actorKind come `recordChange`: utente, chiave API, agente", async () => {
    expect((await entry(false, false, "M")).actorKind).toBe("user");
    expect((await entry(true, false, "M")).actorKind).toBe("api_key");
    expect((await entry(false, true, "M")).actorKind).toBe("agent");
  });

  it("la stessa maschera: le credenziali in un URL non entrano nel registro", async () => {
    const e = await entry(false, false, "Vedi https://ada:segreto@example.test/x");
    expect(JSON.stringify(e.data)).not.toContain("segreto");
    expect(JSON.stringify(e.data)).toContain("ada:***@");
  });
});
