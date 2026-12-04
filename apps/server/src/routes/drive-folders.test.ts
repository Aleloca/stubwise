import { randomBytes, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { driveFiles, driveFolders, projects } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { createFakeEmbeddingClient } from "@stubwise/embeddings";
import { Readable as NodeReadable } from "node:stream";
import { buildApp } from "../app.js";
import { uploadDriveFile } from "../drive/service.js";
import type { ObjectStorage } from "../storage/index.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Le cartelle del Drive (fetta 1 di clienti e cartelle del Drive, 4 dic 2026;
// piano `docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-1-cartelle.md`,
// Task 3): chi le vede e le crea, i caricamenti dentro una cartella, il nome
// unico PER CARTELLA, gli spostamenti (niente cicli, nemmeno in gara), le
// cartelle di un altro progetto o eliminate come destinazione, i permessi
// della riga coerenti con l'esito delle scritture.

function fakeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    putObject: vi.fn(async (key: string, body: Buffer) => void objects.set(key, body)),
    putObjectStream: vi.fn(async (key: string, body: Readable) => {
      const parts: Buffer[] = [];
      for await (const chunk of body) parts.push(chunk as Buffer);
      objects.set(key, Buffer.concat(parts));
    }),
    copyObject: vi.fn(async (from: string, to: string) => void objects.set(to, objects.get(from) ?? Buffer.alloc(0))),
    getSignedDownloadUrl: vi.fn(async (key: string) => `https://bucket.example/${key}`),
    getObjectBytes: async () => {
      throw new Error("getObjectBytes non previsto in questo test");
    },
    deleteObject: vi.fn(async (key: string) => void objects.delete(key)),
  };
}

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let projectId: string;
let otherProjectId: string;
let storage: ReturnType<typeof fakeStorage>;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let dev: U;
let dev2: U;
let viewer: U;
let outsider: U;
let adminCookie: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({
    db: t.db,
    sessionSecret: "x".repeat(40),
    publicUrl: "https://stubwise.example",
    encryptionKey: randomBytes(32).toString("base64"),
    storageFactory: async () => storage as unknown as ObjectStorage,
    embeddingClient: createFakeEmbeddingClient(),
  });
  ({ adminCookie } = await seedUsers(app));
  ({ projectId } = await seedRepository(t.db));
  const [other] = await t.db.insert(projects).values({ name: "Altro", slug: `altro-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  otherProjectId = other!.id;
  lead = await createUserWithSession(app, "lead-df@example.com");
  dev = await createUserWithSession(app, "dev-df@example.com");
  dev2 = await createUserWithSession(app, "dev2-df@example.com");
  viewer = await createUserWithSession(app, "viewer-df@example.com");
  outsider = await createUserWithSession(app, "outsider-df@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  await addMember(app, projectId, dev2.id, "developer");
  await addMember(app, projectId, viewer.id, "viewer");
  // dev vede ANCHE l'altro progetto: le sue cartelle restano comunque fuori dal primo.
  await addMember(app, otherProjectId, dev.id, "developer");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

beforeEach(() => {
  storage = fakeStorage();
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const call = (cookie: string, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const as = (u: U, method: Method, url: string, payload?: unknown) => call(u.headers.cookie, method, url, payload);

const BOUNDARY = "----stubwisedrivefoldersboundary";
function upload(u: U, project: string, filename: string, folderId?: string) {
  const body = Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from("contenuto"),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
  return app.inject({
    method: "POST",
    url: `/api/projects/${project}/drive/files${folderId ? `?folderId=${folderId}` : ""}`,
    headers: { cookie: u.headers.cookie, "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
    payload: body,
  });
}

type Folder = { id: string; parentId: string | null; name: string; permissions: { rename: boolean; move: boolean; delete: boolean } };
type FileRow = { id: string; name: string; driveFolderId: string | null; driveFolderPath: string | null; permissions: { move: boolean } };
let seq = 0;
const unique = (base: string) => `${base} ${++seq}`;

async function mkFolder(u: U, name: string, parentId: string | null = null, project = projectId): Promise<Folder> {
  const res = await as(u, "POST", `/api/projects/${project}/drive/folders`, { parentId, name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Folder;
}
async function mkFile(u: U, name: string, folderId?: string): Promise<FileRow> {
  const res = await upload(u, projectId, name, folderId);
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { file: FileRow }).file;
}
const contents = async (u: U, folderId: string | null) =>
  (await as(u, "GET", `/api/projects/${projectId}/drive/folders/contents${folderId ? `?folderId=${folderId}` : ""}`)).json() as {
    folder: Folder | null;
    path: { id: string; name: string }[];
    folders: Folder[];
    files: FileRow[];
  };
const tree = async (u: U) => ((await as(u, "GET", `/api/projects/${projectId}/drive/folders`)).json() as { items: Folder[] }).items;
const dbFolder = async (id: string) => (await t.db.select().from(driveFolders).where(eq(driveFolders.id, id)))[0]!;
const dbFile = async (id: string) => (await t.db.select().from(driveFiles).where(eq(driveFiles.id, id)))[0]!;

describe("chi vede e chi crea", () => {
  it("un Viewer vede le cartelle ma non ne crea (403 `forbidden`)", async () => {
    const f = await mkFolder(dev, unique("Visibile"));
    expect((await tree(viewer)).map((x) => x.id)).toContain(f.id);
    const res = await as(viewer, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: null, name: "No" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "forbidden" });
  });

  it("un non membro riceve 404 su contents, albero, create, update e delete", async () => {
    const f = await mkFolder(dev, unique("Segreta"));
    for (const [method, url, body] of [
      ["GET", `/api/projects/${projectId}/drive/folders/contents?folderId=${f.id}`, undefined],
      ["GET", `/api/projects/${projectId}/drive/folders`, undefined],
      ["POST", `/api/projects/${projectId}/drive/folders`, { parentId: null, name: "X" }],
      ["PATCH", `/api/drive/folders/${f.id}`, { name: "Y" }],
      ["DELETE", `/api/drive/folders/${f.id}`, undefined],
    ] as const) {
      const res = await as(outsider, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await dbFolder(f.id)).name).toBe(f.name);
  });

  it("il contenuto della radice ha cartelle e file caricati della radice; quello di una cartella le briciole", async () => {
    const a = await mkFolder(dev, unique("Contratti"));
    const b = await mkFolder(dev, "2026", a.id);
    const atRoot = await mkFile(dev, `${unique("radice")}.pdf`);
    const inB = await mkFile(dev, "dentro.pdf", b.id);
    const root = await contents(dev, null);
    expect(root.folder).toBeNull();
    expect(root.path).toEqual([]);
    expect(root.folders.map((x) => x.id)).toContain(a.id);
    expect(root.folders.map((x) => x.id)).not.toContain(b.id);
    expect(root.files.map((x) => x.id)).toContain(atRoot.id);
    expect(root.files.map((x) => x.id)).not.toContain(inB.id);
    const inside = await contents(dev, b.id);
    expect(inside.folder).toMatchObject({ id: b.id, name: "2026" });
    expect(inside.path).toEqual([
      { id: a.id, name: a.name },
      { id: b.id, name: "2026" },
    ]);
    expect(inside.files.map((x) => x.id)).toEqual([inB.id]);
    expect(inside.files[0]!.driveFolderPath).toBe(`${a.name}/2026`);
  });

  it("due sorelle con lo stesso nome (senza maiuscole): 409 `name_taken`; un nome vuoto è 400", async () => {
    const name = unique("Doppia");
    await mkFolder(dev, name);
    const res = await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: null, name: name.toUpperCase() });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "name_taken" });
    expect((await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: null, name: "  " })).statusCode).toBe(400);
  });
});

describe("caricare e spostare i file", () => {
  it("carica DENTRO una cartella: la riga ha `driveFolderId` e `driveFolderPath`", async () => {
    const f = await mkFolder(dev, unique("Contratti"));
    const file = await mkFile(dev, "contratto.pdf", f.id);
    expect(file).toMatchObject({ driveFolderId: f.id, driveFolderPath: f.name });
    expect((await dbFile(file.id)).folderId).toBe(f.id);
  });

  it("stesso nome in due cartelle: nessun «(2)»; spostare l'uno nella cartella dell'altro dà `keptBoth` e «a (2).pdf»", async () => {
    const x = await mkFolder(dev, unique("X"));
    const y = await mkFolder(dev, unique("Y"));
    const a1 = await mkFile(dev, "a.pdf", x.id);
    const a2 = await mkFile(dev, "a.pdf", y.id);
    expect([a1.name, a2.name]).toEqual(["a.pdf", "a.pdf"]);
    const res = await as(dev, "PATCH", `/api/drive/files/${a2.id}`, { folderId: x.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ keptBoth: true, file: { name: "a (2).pdf", driveFolderId: x.id, driveFolderPath: x.name } });
    const back = await as(dev, "PATCH", `/api/drive/files/${a2.id}`, { folderId: null });
    expect(back.json()).toMatchObject({ file: { driveFolderId: null, driveFolderPath: null } });
  });

  it("un file altrui: il Developer lo legge con `move` false e la PATCH è 403; il Project Lead lo legge true e sposta", async () => {
    const dest = await mkFolder(lead, unique("Destinazione"));
    const theirs = await mkFile(dev2, `${unique("altrui")}.pdf`);
    const mine = await mkFile(dev, `${unique("mio")}.pdf`);
    const rowFor = async (u: U, id: string) => (await contents(u, null)).files.find((f) => f.id === id)!;
    expect((await rowFor(dev, theirs.id)).permissions.move).toBe(false);
    const denied = await as(dev, "PATCH", `/api/drive/files/${theirs.id}`, { folderId: dest.id });
    expect(denied.statusCode).toBe(403);
    expect((await dbFile(theirs.id)).folderId).toBeNull();
    expect((await rowFor(dev, mine.id)).permissions.move).toBe(true);
    expect((await as(dev, "PATCH", `/api/drive/files/${mine.id}`, { folderId: dest.id })).statusCode).toBe(200);
    expect((await rowFor(lead, theirs.id)).permissions.move).toBe(true);
    expect((await as(lead, "PATCH", `/api/drive/files/${theirs.id}`, { folderId: dest.id })).statusCode).toBe(200);
    // Il Viewer non ha `drive.upload`: nemmeno sul suo (non ne ha) — legge false.
    expect((await contents(viewer, dest.id)).files.every((f) => f.permissions.move === false)).toBe(true);
  });

  it("la ricerca globale trova un file in una sottocartella e ne dà il percorso", async () => {
    const a = await mkFolder(dev, unique("Clienti"));
    const b = await mkFolder(dev, "Acme", a.id);
    const name = `trovami-${randomUUID().slice(0, 8)}.pdf`;
    await mkFile(dev, name, b.id);
    const res = await as(dev, "GET", `/api/drive/files?q=${encodeURIComponent(name.slice(0, 15))}`);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: FileRow[] }).items.find((f) => f.name === name)).toMatchObject({ driveFolderPath: `${a.name}/Acme` });
  });
});

describe("destinazioni che non valgono", () => {
  it("una cartella di un altro progetto come destinazione: 404 e niente scritto (upload, create, sposta file, sposta cartella)", async () => {
    const foreign = await mkFolder(dev, unique("Fuori"), null, otherProjectId);
    const here = await mkFolder(dev, unique("Qui"));
    const file = await mkFile(dev, `${unique("fermo")}.pdf`);
    const before = (await t.db.select().from(driveFiles).where(eq(driveFiles.projectId, projectId))).length;
    storage.putObjectStream.mockClear();

    const up = await upload(dev, projectId, "intruso.pdf", foreign.id);
    expect(up.statusCode).toBe(404);
    expect(storage.putObjectStream).not.toHaveBeenCalled();
    expect((await t.db.select().from(driveFiles).where(eq(driveFiles.projectId, projectId))).length).toBe(before);

    expect((await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: foreign.id, name: "Figlia" })).statusCode).toBe(404);
    expect(await t.db.select().from(driveFolders).where(eq(driveFolders.parentId, foreign.id))).toEqual([]);

    expect((await as(dev, "PATCH", `/api/drive/files/${file.id}`, { folderId: foreign.id })).statusCode).toBe(404);
    expect((await dbFile(file.id)).folderId).toBeNull();

    expect((await as(dev, "PATCH", `/api/drive/folders/${here.id}`, { parentId: foreign.id })).statusCode).toBe(404);
    expect((await dbFolder(here.id)).parentId).toBeNull();
  });

  it("una cartella eliminata (lapide) come destinazione: 404", async () => {
    const gone = await mkFolder(dev, unique("Eliminata"));
    expect((await as(dev, "DELETE", `/api/drive/folders/${gone.id}`)).statusCode).toBe(204);
    const file = await mkFile(dev, `${unique("resta")}.pdf`);
    expect((await upload(dev, projectId, "no.pdf", gone.id)).statusCode).toBe(404);
    expect((await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: gone.id, name: "Figlia" })).statusCode).toBe(404);
    expect((await as(dev, "PATCH", `/api/drive/files/${file.id}`, { folderId: gone.id })).statusCode).toBe(404);
    expect((await as(dev, "GET", `/api/projects/${projectId}/drive/folders/contents?folderId=${gone.id}`)).statusCode).toBe(404);
    expect((await as(dev, "PATCH", `/api/drive/folders/${gone.id}`, { name: "Risorta" })).statusCode).toBe(404);
  });

  it("la cartella eliminata DURANTE il caricamento (dopo il controllo della rotta): 404 sotto il lock, nessuna riga, l'oggetto tolto", async () => {
    const gone = await mkFolder(dev, unique("Sparisce"));
    // La rotta l'ha già vista viva; poi la lapide, poi arriva l'insert: è il servizio a doverlo dire.
    await t.db.update(driveFolders).set({ deletedAt: new Date() }).where(eq(driveFolders.id, gone.id));
    const name = `${unique("tardi")}.pdf`;
    const err = await uploadDriveFile(t.db, storage as unknown as ObjectStorage, { id: dev.id, instancePermissions: new Set() }, projectId, {
      filename: name,
      mime: "application/pdf",
      stream: NodeReadable.from([Buffer.from("x")]),
      truncated: () => false,
    }, { folderId: gone.id }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: "not_found" });
    expect(await t.db.select().from(driveFiles).where(eq(driveFiles.name, name))).toEqual([]);
    expect([...storage.objects.keys()].some((k) => k.endsWith(name.replace(/ /g, "_")))).toBe(false);
  });

  it("un admin con un id che non esiste: 404", async () => {
    const res = await call(adminCookie, "PATCH", `/api/drive/folders/${randomUUID()}`, { name: "Niente" });
    expect(res.statusCode).toBe(404);
  });
});

describe("spostare le cartelle", () => {
  it("dentro sé stessa o una sua discendente: 400 `invalid_move`", async () => {
    const a = await mkFolder(dev, unique("A"));
    const b = await mkFolder(dev, "B", a.id);
    const c = await mkFolder(dev, "C", b.id);
    for (const target of [a.id, c.id]) {
      const res = await as(dev, "PATCH", `/api/drive/folders/${a.id}`, { parentId: target });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "invalid_move" });
    }
    expect((await dbFolder(a.id)).parentId).toBeNull();
    // Spostarla in una sorella va.
    const s = await mkFolder(dev, unique("Sorella"));
    expect((await as(dev, "PATCH", `/api/drive/folders/${c.id}`, { parentId: s.id })).statusCode).toBe(200);
    expect((await dbFolder(c.id)).parentId).toBe(s.id);
  });

  it("due PATCH concorrenti A→dentro B e B→dentro A: una passa, l'altra 400, nessun ciclo", async () => {
    for (let round = 0; round < 3; round++) {
      const a = await mkFolder(dev, unique("Gara A"));
      const b = await mkFolder(dev, unique("Gara B"));
      const [r1, r2] = await Promise.all([
        as(dev, "PATCH", `/api/drive/folders/${a.id}`, { parentId: b.id }),
        as(dev, "PATCH", `/api/drive/folders/${b.id}`, { parentId: a.id }),
      ]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 400]);
      const [fa, fb] = [await dbFolder(a.id), await dbFolder(b.id)];
      expect(fa.parentId === b.id && fb.parentId === a.id).toBe(false);
    }
  });

  it("spostare in una cartella con una sorella dello stesso nome: 409 `name_taken`", async () => {
    const p = await mkFolder(dev, unique("Padre"));
    await mkFolder(dev, "Doppione", p.id);
    const other = await mkFolder(dev, "doppione", (await mkFolder(dev, unique("Altrove"))).id);
    const res = await as(dev, "PATCH", `/api/drive/folders/${other.id}`, { parentId: p.id });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "name_taken" });
  });
});

describe("profondità e cicli (review della fetta 1)", () => {
  /** Una catena di `n` cartelle scritta direttamente nel DB (anche oltre il tetto: dati di prima o sbagliati). */
  async function chain(n: number, base = unique("Catena")): Promise<string[]> {
    const ids: string[] = [];
    let parentId: string | null = null;
    for (let i = 0; i < n; i++) {
      const [row]: { id: string }[] = await t.db.insert(driveFolders).values({ projectId, parentId, name: i === 0 ? base : `L${i}`, createdBy: dev.id }).returning({ id: driveFolders.id });
      ids.push(row!.id);
      parentId = row!.id;
    }
    return ids;
  }

  it("creare oltre il tetto di 32 livelli: 400 `too_deep`; al 32° va", async () => {
    const ids = await chain(31);
    const at32 = await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: ids[30], name: "Trentaduesima" });
    expect(at32.statusCode, at32.body).toBe(201);
    const at33 = await as(dev, "POST", `/api/projects/${projectId}/drive/folders`, { parentId: (at32.json() as Folder).id, name: "Troppo" });
    expect(at33.statusCode).toBe(400);
    expect(at33.json()).toMatchObject({ code: "too_deep" });
    // Anche caricare non c'entra: il tetto è sulle cartelle, i file in fondo vanno.
    expect((await upload(dev, projectId, "in-fondo.pdf", (at32.json() as Folder).id)).statusCode).toBe(201);
  });

  it("spostare un sottoalbero che supererebbe il tetto: 400 `too_deep` (profondità del padre più altezza del sottoalbero)", async () => {
    const deep = await chain(31);
    const sub = await chain(2);
    const res = await as(dev, "PATCH", `/api/drive/folders/${sub[0]}`, { parentId: deep[30] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "too_deep" });
    expect((await dbFolder(sub[0]!)).parentId).toBeNull();
    // Con un livello in meno ci sta: 30 + 2 = 32.
    expect((await as(dev, "PATCH", `/api/drive/folders/${sub[0]}`, { parentId: deep[29] })).statusCode).toBe(200);
  });

  it("una catena già più lunga di 100 nel DB: spostarne la radice in fondo è un ciclo, e viene visto (400, nessun ciclo)", async () => {
    const ids = await chain(102);
    const res = await as(dev, "PATCH", `/api/drive/folders/${ids[0]}`, { parentId: ids[101] });
    expect(res.statusCode).toBe(400);
    expect(["invalid_move", "too_deep"]).toContain((res.json() as { code: string }).code);
    expect((await dbFolder(ids[0]!)).parentId).toBeNull();
  });

  it("un ciclo già nel DB non fa girare all'infinito né il contenuto né i permessi", async () => {
    const [a, b] = await chain(2);
    await t.db.update(driveFolders).set({ parentId: b }).where(eq(driveFolders.id, a!));
    const res = await as(dev, "GET", `/api/projects/${projectId}/drive/folders/contents?folderId=${a}`);
    expect(res.statusCode).toBe(200);
    expect((await as(dev, "GET", `/api/projects/${projectId}/drive/folders`)).statusCode).toBe(200);
    // Rimesso a posto per gli altri test.
    await t.db.update(driveFolders).set({ parentId: null }).where(eq(driveFolders.id, a!));
  });

  it("il sottoalbero resta nel progetto: una riga di un altro progetto appesa sotto la mia cartella non conta", async () => {
    const own = await mkFolder(dev, unique("Mia sola"));
    // Dati sbagliati (l'integrità fra progetti è nel servizio): una cartella altrui di un altro progetto sotto la mia.
    await t.db.insert(driveFolders).values({ projectId: otherProjectId, parentId: own.id, name: "Intrusa", createdBy: dev2.id });
    expect((await as(dev, "PATCH", `/api/drive/folders/${own.id}`, { name: unique("Rinominata") })).statusCode).toBe(200);
  });

  it("gli elementi altrui oltre il livello 100 contano per i permessi e per la scrittura", async () => {
    const ids = await chain(102);
    await t.db.update(driveFolders).set({ createdBy: dev2.id }).where(eq(driveFolders.id, ids[101]!));
    const row = (await tree(dev)).find((f) => f.id === ids[0])!;
    expect(row.permissions.rename).toBe(false);
    expect((await as(dev, "PATCH", `/api/drive/folders/${ids[0]}`, { name: unique("No") })).statusCode).toBe(403);
  });
});

describe("tetti e campi (review della fetta 1)", () => {
  it("il contenuto di una cartella: al più 500 file, per nome, e `truncated` lo dice", async () => {
    const f = await mkFolder(dev, unique("Tanti"));
    const [max] = await t.db.select({ n: sql<number>`coalesce(max(${driveFiles.number}), 0)::int` }).from(driveFiles).where(eq(driveFiles.projectId, projectId));
    await t.db.insert(driveFiles).values(
      Array.from({ length: 501 }, (_, i) => ({
        projectId,
        number: max!.n + 1 + i,
        name: `f${String(i).padStart(3, "0")}.pdf`,
        mime: "application/pdf",
        type: "pdf" as const,
        sizeBytes: 1,
        storageKey: `k/${randomUUID()}`,
        folderId: f.id,
        addedBy: dev.id,
      })),
    );
    const c = (await as(dev, "GET", `/api/projects/${projectId}/drive/folders/contents?folderId=${f.id}`)).json() as { files: FileRow[]; truncated: boolean };
    expect(c.files).toHaveLength(500);
    expect(c.truncated).toBe(true);
    expect(c.files[0]!.name).toBe("f000.pdf");
    expect(c.files[499]!.name).toBe("f499.pdf");
    const small = await mkFolder(dev, unique("Pochi"));
    expect(((await as(dev, "GET", `/api/projects/${projectId}/drive/folders/contents?folderId=${small.id}`)).json() as { truncated: boolean }).truncated).toBe(false);
  });

  it("«Riprova» su un file in una cartella risponde col suo percorso", async () => {
    const f = await mkFolder(lead, unique("Riprova"));
    const file = await mkFile(lead, "riprova.pdf", f.id);
    await t.db.update(driveFiles).set({ contentStatus: "error" }).where(eq(driveFiles.id, file.id));
    const res = await as(lead, "POST", `/api/drive/files/${file.id}/retry`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ driveFolderId: f.id, driveFolderPath: f.name });
  });
});

describe("eliminare", () => {
  it("una cartella con un file vivo: 409 `folder_not_empty`; con una sottocartella anche; vuota: 204 e sparisce dall'elenco", async () => {
    const full = await mkFolder(dev, unique("Piena"));
    await mkFile(dev, "dentro.pdf", full.id);
    const res = await as(dev, "DELETE", `/api/drive/folders/${full.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "folder_not_empty" });
    const parent = await mkFolder(dev, unique("Con figlia"));
    await mkFolder(dev, "Figlia", parent.id);
    expect((await as(dev, "DELETE", `/api/drive/folders/${parent.id}`)).statusCode).toBe(409);
    const empty = await mkFolder(dev, unique("Vuota"));
    expect((await as(dev, "DELETE", `/api/drive/folders/${empty.id}`)).statusCode).toBe(204);
    expect((await tree(dev)).map((f) => f.id)).not.toContain(empty.id);
    expect((await dbFolder(empty.id)).deletedAt).not.toBeNull();
    // Il nome torna libero.
    await mkFolder(dev, empty.name);
  });

  it("una cartella con un file ELIMINATO dentro si elimina", async () => {
    const f = await mkFolder(dev, unique("Svuotata"));
    const file = await mkFile(dev, "via.pdf", f.id);
    expect((await as(dev, "DELETE", `/api/drive/files/${file.id}`)).statusCode).toBe(204);
    expect((await as(dev, "DELETE", `/api/drive/folders/${f.id}`)).statusCode).toBe(204);
  });
});

describe("permessi sulle cartelle", () => {
  it("un Developer rinomina la SUA cartella vuota; non quella di un altro né la sua con un file altrui; il Project Lead sì", async () => {
    const own = await mkFolder(dev, unique("Mia"));
    const others = await mkFolder(dev2, unique("Sua"));
    const mixed = await mkFolder(dev, unique("Mista"));
    await mkFile(dev2, "altrui.pdf", mixed.id);
    const nested = await mkFolder(dev, unique("Annidata"));
    await mkFolder(dev2, "Figlia altrui", nested.id);

    const perms = async (u: U, id: string) => (await tree(u)).find((f) => f.id === id)!.permissions;
    expect(await perms(dev, own.id)).toEqual({ rename: true, move: true, delete: true });
    for (const id of [others.id, mixed.id, nested.id]) {
      expect(await perms(dev, id)).toEqual({ rename: false, move: false, delete: false });
      const res = await as(dev, "PATCH", `/api/drive/folders/${id}`, { name: unique("Tentativo") });
      expect(res.statusCode).toBe(403);
    }
    expect((await as(dev, "PATCH", `/api/drive/folders/${own.id}`, { name: unique("Mia rinominata") })).statusCode).toBe(200);
    expect((await as(dev, "DELETE", `/api/drive/folders/${others.id}`)).statusCode).toBe(403);
    expect((await as(dev, "PATCH", `/api/drive/folders/${others.id}`, { parentId: own.id })).statusCode).toBe(403);

    expect(await perms(lead, mixed.id)).toEqual({ rename: true, move: true, delete: true });
    expect((await as(lead, "PATCH", `/api/drive/folders/${mixed.id}`, { name: unique("Del lead") })).statusCode).toBe(200);
    // Il Viewer non ha `drive.upload`: nemmeno una sua cartella (non ne ha) — tutto false.
    expect(await perms(viewer, own.id)).toEqual({ rename: false, move: false, delete: false });
    // I permessi della riga nel contenuto coincidono con quelli dell'albero.
    expect((await contents(dev, null)).folders.find((f) => f.id === others.id)!.permissions.rename).toBe(false);
  });

  it("la cartella con la lapide non conta come elemento altrui né come contenuto", async () => {
    const own = await mkFolder(dev, unique("Pulita"));
    const child = await mkFolder(dev2, "Tolta", own.id);
    await t.db.update(driveFolders).set({ deletedAt: new Date() }).where(and(eq(driveFolders.id, child.id), isNull(driveFolders.deletedAt)));
    expect((await tree(dev)).find((f) => f.id === own.id)!.permissions).toEqual({ rename: true, move: true, delete: true });
    expect((await as(dev, "DELETE", `/api/drive/folders/${own.id}`)).statusCode).toBe(204);
  });
});
