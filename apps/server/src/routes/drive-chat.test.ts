import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { chatChannels, chatMessageAttachments, chatMessages, driveContentJobs, driveFiles } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { StorageObjectNotFound, type ObjectStorage } from "../storage/index.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Il Drive e la Chat (area 5, fetta 2, F2.4): «Save to Drive» è una COPIA
// dell'oggetto, mai un riferimento; le citazioni `drive` (il «#» e i codici F
// scritti a mano) le vede solo chi vede il file.

function fakeStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    origin: "https://bucket.example",
    putObject: vi.fn(async (key: string, body: Buffer) => void objects.set(key, body)),
    putObjectStream: vi.fn(async (key: string, body: AsyncIterable<Buffer>) => {
      const parts: Buffer[] = [];
      for await (const c of body) parts.push(c);
      objects.set(key, Buffer.concat(parts));
    }),
    copyObject: vi.fn(async (from: string, to: string) => {
      const src = objects.get(from);
      if (!src) throw new StorageObjectNotFound(from);
      objects.set(to, Buffer.from(src));
    }),
    getSignedDownloadUrl: vi.fn(async (key: string) => `https://bucket.example/${key}`),
    // Area 6, F3: non serve a questi test; chiamarlo è un errore.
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
let active: ObjectStorage | null;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let dev: U;
let viewer: U;
let outsider: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({
    db: t.db,
    sessionSecret: "x".repeat(40),
    publicUrl: "https://stubwise.example",
    encryptionKey: randomBytes(32).toString("base64"),
    storageFactory: async () => active,
  });
  await seedUsers(app);
  ({ projectId } = await seedRepository(t.db));
  ({ projectId: otherProjectId } = await seedRepository(t.db));
  lead = await createUserWithSession(app, "lead-dc@example.com");
  dev = await createUserWithSession(app, "dev-dc@example.com");
  viewer = await createUserWithSession(app, "viewer-dc@example.com");
  outsider = await createUserWithSession(app, "outsider-dc@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  await addMember(app, projectId, viewer.id, "viewer");
  await addMember(app, otherProjectId, dev.id, "developer");
  await addMember(app, otherProjectId, outsider.id, "developer");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

beforeEach(() => {
  storage = fakeStorage();
  active = storage;
});

const as = (u: U, method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const idOf = (res: { json: () => unknown }) => (res.json() as { id: string }).id;

function multipart(filename: string, contentType: string, content = Buffer.from("contenuto")) {
  const BOUNDARY = "----stubwisedc";
  return {
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
    payload: Buffer.concat([
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]),
  };
}
async function general(project: string): Promise<string> {
  const [row] = await t.db
    .select({ id: chatChannels.id })
    .from(chatChannels)
    .where(and(eq(chatChannels.projectId, project), eq(chatChannels.isGeneral, true)));
  return row!.id;
}
/** Un messaggio con un allegato, nel canale: restituisce messaggio e allegato. */
async function sent(by: U, channelId: string, filename = "preventivo.pdf"): Promise<{ messageId: string; attachmentId: string }> {
  const m = multipart(filename, "application/pdf", Buffer.from(`il file ${filename}`));
  const up = await app.inject({ method: "POST", url: `/api/chat/channels/${channelId}/attachments`, headers: { cookie: by.headers.cookie, ...m.headers }, payload: m.payload });
  expect(up.statusCode, up.body).toBe(201);
  const attachmentId = idOf(up);
  const msg = await as(by, "POST", `/api/chat/channels/${channelId}/messages`, { text: "ecco", attachmentIds: [attachmentId] });
  expect(msg.statusCode, msg.body).toBe(201);
  return { messageId: idOf(msg), attachmentId };
}
async function driveUpload(by: U, project: string, filename: string): Promise<{ id: string; code: string }> {
  const m = multipart(filename, "application/pdf");
  const res = await app.inject({ method: "POST", url: `/api/projects/${project}/drive/files`, headers: { cookie: by.headers.cookie, ...m.headers }, payload: m.payload });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { file: { id: string; code: string } }).file;
}
type Upload = { file: { id: string; code: string; name: string; projectId: string }; keptBoth: boolean };
type Cite = { kind: string; id: string; label: string; code: string | null; drive: { type: string; projectCode: string; projectName: string; opens90d: number } | null };
const citationsOf = async (u: U, messageId: string) => ((await as(u, "GET", `/api/chat/messages/${messageId}`)).json() as { citations: Cite[] }).citations;

describe("«Save to Drive» dalla Chat", () => {
  it("da un canale di progetto: una COPIA con la sua chiave del Drive, nel progetto del canale", async () => {
    const g = await general(projectId);
    const { attachmentId } = await sent(dev, g);
    const res = await as(dev, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, {});
    expect(res.statusCode, res.body).toBe(201);
    const saved = res.json() as Upload;
    expect(saved.file).toMatchObject({ name: "preventivo.pdf", projectId });
    const [att] = await t.db.select().from(chatMessageAttachments).where(eq(chatMessageAttachments.id, attachmentId));
    const [row] = await t.db.select().from(driveFiles).where(eq(driveFiles.id, saved.file.id));
    expect(row!.storageKey!).not.toBe(att!.storageKey);
    expect(row!.storageKey!.startsWith(`drive/${projectId}/`)).toBe(true);
    expect(storage.copyObject).toHaveBeenCalledWith(att!.storageKey, row!.storageKey!);
    expect(row!.sizeBytes).toBe(att!.sizeBytes);
    expect(storage.objects.get(row!.storageKey!)!.toString()).toBe("il file preventivo.pdf");
  });

  it("eliminare il messaggio lascia il file del Drive; eliminare il file del Drive lascia il messaggio", async () => {
    const g = await general(projectId);
    const one = await sent(dev, g, "uno.pdf");
    const saved = (await as(dev, "POST", `/api/chat/attachments/${one.attachmentId}/save-to-drive`, {})).json() as Upload;
    const [row] = await t.db.select().from(driveFiles).where(eq(driveFiles.id, saved.file.id));
    expect((await as(dev, "DELETE", `/api/chat/messages/${one.messageId}`)).statusCode).toBe(204);
    expect(storage.objects.has(row!.storageKey!)).toBe(true);
    expect((await as(dev, "GET", `/api/drive/files/${saved.file.id}/download`)).statusCode).toBe(302);

    const two = await sent(dev, g, "due.pdf");
    const [att] = await t.db.select().from(chatMessageAttachments).where(eq(chatMessageAttachments.id, two.attachmentId));
    const saved2 = (await as(dev, "POST", `/api/chat/attachments/${two.attachmentId}/save-to-drive`, {})).json() as Upload;
    expect((await as(dev, "DELETE", `/api/drive/files/${saved2.file.id}`)).statusCode).toBe(204);
    expect(storage.objects.has(att!.storageKey)).toBe(true);
    expect((await as(dev, "GET", `/api/chat/attachments/${two.attachmentId}/download`)).statusCode).toBe(302);
  });

  it("senza drive.upload 403; un DM vuole il progetto; chi non legge il messaggio 404; un progetto diverso da quello del canale 400", async () => {
    const g = await general(projectId);
    const { attachmentId } = await sent(dev, g);
    expect((await as(viewer, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, {})).statusCode).toBe(403);
    expect((await as(outsider, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, {})).statusCode).toBe(404);
    expect((await as(dev, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, { projectId: otherProjectId })).json()).toMatchObject({ code: "project_mismatch" });

    const dm = idOf(await as(dev, "POST", "/api/chat/dm", { personIds: [outsider.id] }));
    const inDm = await sent(dev, dm, "nel-dm.pdf");
    expect((await as(dev, "POST", `/api/chat/attachments/${inDm.attachmentId}/save-to-drive`, {})).json()).toMatchObject({ code: "project_required" });
    // L'altro del DM legge il messaggio, ma nel progetto non è membro: 404 come un progetto che non c'è.
    expect((await as(outsider, "POST", `/api/chat/attachments/${inDm.attachmentId}/save-to-drive`, { projectId })).statusCode).toBe(404);
    const ok = await as(dev, "POST", `/api/chat/attachments/${inDm.attachmentId}/save-to-drive`, { projectId: otherProjectId });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((ok.json() as Upload).file.projectId).toBe(otherProjectId);
  });

  it("un allegato in sospeso (non ancora mandato) non si salva: si salva ciò che si legge in un messaggio", async () => {
    const g = await general(projectId);
    const m = multipart("sospeso.pdf", "application/pdf");
    const up = await app.inject({ method: "POST", url: `/api/chat/channels/${g}/attachments`, headers: { cookie: dev.headers.cookie, ...m.headers }, payload: m.payload });
    expect((await as(dev, "POST", `/api/chat/attachments/${idOf(up)}/save-to-drive`, {})).statusCode).toBe(404);
  });
});

type Att = { id: string; filename: string; mimeType: string; sizeBytes: number };
const attachmentsOfMessage = async (u: U, messageId: string) =>
  ((await as(u, "GET", `/api/chat/messages/${messageId}`)).json() as { attachments: Att[] }).attachments;

describe("«From the project's Drive»: allegare un file del Drive a un messaggio", () => {
  it("nel canale del progetto: una COPIA sotto una chiave della Chat, dopo gli allegati caricati", async () => {
    const g = await general(projectId);
    const file = await driveUpload(dev, projectId, "Capitolato.pdf");
    const m = multipart("foto.pdf", "application/pdf");
    const up = await app.inject({ method: "POST", url: `/api/chat/channels/${g}/attachments`, headers: { cookie: dev.headers.cookie, ...m.headers }, payload: m.payload });
    const res = await as(dev, "POST", `/api/chat/channels/${g}/messages`, { text: "", attachmentIds: [idOf(up)], driveFileIds: [file.id] });
    expect(res.statusCode, res.body).toBe(201);
    const atts = await attachmentsOfMessage(viewer, idOf(res));
    expect(atts.map((a) => a.filename)).toEqual(["foto.pdf", "Capitolato.pdf"]);
    const [copy] = await t.db.select().from(chatMessageAttachments).where(eq(chatMessageAttachments.id, atts[1]!.id));
    const [src] = await t.db.select().from(driveFiles).where(eq(driveFiles.id, file.id));
    expect(copy!.storageKey.startsWith(`chat/${g}/`)).toBe(true);
    expect(copy!.storageKey).not.toBe(src!.storageKey);
    expect(storage.objects.get(copy!.storageKey)).toEqual(storage.objects.get(src!.storageKey!));
    // Chi legge il canale lo scarica come ogni allegato.
    expect((await as(viewer, "GET", `/api/chat/attachments/${atts[1]!.id}/download`)).statusCode).toBe(302);
  });

  it("un file di UN ALTRO PROGETTO è rifiutato: chi legge il canale non lo vede; niente si copia, niente messaggio", async () => {
    const g = await general(projectId);
    const foreign = await driveUpload(dev, otherProjectId, "Riservato.pdf");
    const before = storage.objects.size;
    const res = await as(dev, "POST", `/api/chat/channels/${g}/messages`, { text: "guarda", driveFileIds: [foreign.id] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "drive_file_not_shareable" });
    expect(storage.objects.size).toBe(before);
    expect(storage.copyObject).not.toHaveBeenCalled();
    expect(await t.db.select().from(chatMessages).where(eq(chatMessages.body, "guarda"))).toHaveLength(0);
  });

  it("un file che chi scrive non vede: 400 come uno che non c'è", async () => {
    const g = await general(projectId);
    const foreign = await driveUpload(dev, otherProjectId, "Altrove.pdf");
    const res = await as(lead, "POST", `/api/chat/channels/${g}/messages`, { text: "x", driveFileIds: [foreign.id] });
    expect(res.json()).toMatchObject({ code: "invalid_drive_files" });
  });

  it("in un DM: va se TUTTI i membri vedono il file, no se uno non lo vede", async () => {
    const file = await driveUpload(dev, otherProjectId, "Condiviso.pdf");
    const both = idOf(await as(dev, "POST", "/api/chat/dm", { personIds: [outsider.id] }));
    const ok = await as(dev, "POST", `/api/chat/channels/${both}/messages`, { text: "ecco", driveFileIds: [file.id] });
    expect(ok.statusCode, ok.body).toBe(201);
    const withLead = idOf(await as(dev, "POST", "/api/chat/dm", { personIds: [lead.id] }));
    const no = await as(dev, "POST", `/api/chat/channels/${withLead}/messages`, { text: "ecco", driveFileIds: [file.id] });
    expect(no.json()).toMatchObject({ code: "drive_file_not_shareable" });
  });

  it("un membro aggiunto DOPO: in un privato di progetto solo file di quel progetto, anche se oggi tutti vedono l'altro", async () => {
    // dev vede entrambi i progetti ed è l'unico membro: col controllo sui lettori di oggi passerebbe.
    const priv = idOf(await as(dev, "POST", "/api/chat/channels", { projectId, name: `riservato-${Date.now()}`, visibility: "private" }));
    const foreign = await driveUpload(dev, otherProjectId, "Altro progetto.pdf");
    const no = await as(dev, "POST", `/api/chat/channels/${priv}/messages`, { text: "x", driveFileIds: [foreign.id] });
    expect(no.json()).toMatchObject({ code: "drive_file_not_shareable" });
    expect(storage.copyObject).not.toHaveBeenCalled();
    // Un file del progetto del canale sì; e chi entra dopo lo legge perché vede il progetto per costruzione.
    const own = await driveUpload(dev, projectId, "Del progetto.pdf");
    const ok = await as(dev, "POST", `/api/chat/channels/${priv}/messages`, { text: "y", driveFileIds: [own.id] });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await as(dev, "POST", `/api/chat/channels/${priv}/members`, { personIds: [lead.id] })).statusCode).toBe(200);
    const [att] = await attachmentsOfMessage(lead, idOf(ok));
    expect((await as(lead, "GET", `/api/chat/attachments/${att!.id}/download`)).statusCode).toBe(302);
  });

  it("un canale generale, anche privato: nessun file del Drive (chi lo gestisce può invitare chiunque dopo)", async () => {
    const gen = idOf(await as(dev, "POST", "/api/chat/channels", { projectId: null, name: `generale-${Date.now()}`, visibility: "private" }));
    const own = await driveUpload(dev, projectId, "Qualsiasi.pdf");
    expect((await as(dev, "POST", `/api/chat/channels/${gen}/messages`, { text: "x", driveFileIds: [own.id] })).json()).toMatchObject({
      code: "drive_file_not_shareable",
    });
  });

  it("un file nascosto non si allega; il tetto conta caricati e file del Drive insieme", async () => {
    const g = await general(projectId);
    const file = await driveUpload(dev, projectId, "Nascosto.pdf");
    await t.db.update(driveFiles).set({ hidden: true }).where(eq(driveFiles.id, file.id));
    expect((await as(lead, "POST", `/api/chat/channels/${g}/messages`, { text: "x", driveFileIds: [file.id] })).json()).toMatchObject({
      code: "drive_file_not_shareable",
    });
    const many = await Promise.all(Array.from({ length: 6 }, (_, i) => driveUpload(dev, projectId, `f${i}.pdf`)));
    const ups = [];
    for (let i = 0; i < 5; i++) {
      const m = multipart(`u${i}.pdf`, "application/pdf");
      ups.push(idOf(await app.inject({ method: "POST", url: `/api/chat/channels/${g}/attachments`, headers: { cookie: dev.headers.cookie, ...m.headers }, payload: m.payload })));
    }
    const res = await as(dev, "POST", `/api/chat/channels/${g}/messages`, { text: "x", attachmentIds: ups, driveFileIds: many.map((f) => f.id) });
    expect(res.json()).toMatchObject({ code: "invalid_attachments" });
  });
});

describe("le citazioni `drive`", () => {
  it("col «#» e col codice F scritto a mano: la scheda per chi vede il file; chi non è membro non la vede", async () => {
    const picked = await driveUpload(dev, projectId, "Contratto quadro.pdf");
    const written = await driveUpload(dev, projectId, "listino.pdf");
    const dm = idOf(await as(dev, "POST", "/api/chat/dm", { personIds: [outsider.id] }));
    const res = await as(dev, "POST", `/api/chat/channels/${dm}/messages`, {
      text: `Guarda Contratto quadro.pdf e ${written.code}`,
      citations: [{ kind: "drive", id: picked.id }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const messageId = idOf(res);
    const mine = await citationsOf(dev, messageId);
    expect(mine.map((c) => c.id).sort()).toEqual([picked.id, written.id].sort());
    expect(mine.find((c) => c.id === picked.id)).toMatchObject({ kind: "drive", label: "Contratto quadro.pdf", code: picked.code, drive: { type: "pdf" } });
    // L'altro del DM legge il messaggio ma non è membro del progetto: niente scheda.
    expect(await citationsOf(outsider, messageId)).toEqual([]);
    // E il filtro «con citazioni» della ricerca: lo trova chi vede il file, non l'altro.
    const hits = async (u: U) =>
      ((await as(u, "GET", `/api/chat/search?q=${encodeURIComponent("Guarda Contratto")}&withCitations=true`)).json() as { items: { message: { id: string } }[] }).items.map(
        (h) => h.message.id,
      );
    expect(await hits(dev)).toContain(messageId);
    expect(await hits(outsider)).not.toContain(messageId);
  });

  it("un file scelto col «#» che il testo non nomina più non resta; uno eliminato sparisce dalla lettura", async () => {
    const g = await general(projectId);
    const f = await driveUpload(dev, projectId, "Bozza.pdf");
    const dropped = await as(dev, "POST", `/api/chat/channels/${g}/messages`, { text: "niente nomi qui", citations: [{ kind: "drive", id: f.id }] });
    expect(await citationsOf(dev, idOf(dropped))).toEqual([]);
    const kept = await as(dev, "POST", `/api/chat/channels/${g}/messages`, { text: `vedi ${f.code}` });
    const messageId = idOf(kept);
    expect((await citationsOf(viewer, messageId)).map((c) => c.id)).toEqual([f.id]);
    expect((await as(dev, "DELETE", `/api/drive/files/${f.id}`)).statusCode).toBe(204);
    expect(await citationsOf(dev, messageId)).toEqual([]);
  });

  it("un codice F di un progetto che chi scrive non vede resta testo", async () => {
    const hidden = await driveUpload(outsider, otherProjectId, "riservato.pdf");
    const g = await general(projectId);
    const res = await as(lead, "POST", `/api/chat/channels/${g}/messages`, { text: `prova ${hidden.code}` });
    expect(await citationsOf(lead, idOf(res))).toEqual([]);
  });
});

describe("review della fetta 2: la Chat", () => {
  it("Save to Drive in gara con l'eliminazione: l'oggetto della Chat non c'è più, 404 e non 500", async () => {
    const channel = await general(projectId);
    const { attachmentId } = await sent(dev, channel, "sparito.pdf");
    const [att] = await t.db.select().from(chatMessageAttachments).where(eq(chatMessageAttachments.id, attachmentId));
    storage.objects.delete(att!.storageKey);
    const res = await as(dev, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, {});
    expect(res.statusCode, res.body).toBe(404);
    expect(await t.db.select().from(driveFiles).where(eq(driveFiles.name, "sparito.pdf"))).toEqual([]);
  });

  it("gli allegati della Chat: UN file e nessun campo (400 `invalid_multipart`); un NUL nel nome non è un 500", async () => {
    const channel = await general(projectId);
    const BOUNDARY = "----stubwisedc";
    const payload = Buffer.concat([
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="extra"\r\n\r\nvalore\r\n`),
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="campi.pdf"\r\nContent-Type: application/pdf\r\n\r\nx\r\n--${BOUNDARY}--\r\n`),
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/chat/channels/${channel}/attachments`,
      headers: { cookie: dev.headers.cookie, "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload,
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_multipart" });
    expect(storage.putObject).not.toHaveBeenCalled();
    const m = multipart("nul\u0000lo\u202E.pdf", "application/pdf");
    const up = await app.inject({ method: "POST", url: `/api/chat/channels/${channel}/attachments`, headers: { cookie: dev.headers.cookie, ...m.headers }, payload: m.payload });
    expect(up.statusCode, up.body).toBe(201);
    expect((up.json() as { filename: string }).filename).toBe("nullo.pdf");
  });
});

describe("il contenuto (fetta 3, F3.1)", () => {
  it("una copia da «Save to Drive» accoda anche lei il job del contenuto", async () => {
    const channel = await general(projectId);
    const { attachmentId } = await sent(dev, channel, "da-chat.pdf");
    const saved = await as(dev, "POST", `/api/chat/attachments/${attachmentId}/save-to-drive`, {});
    expect(saved.statusCode, saved.body).toBe(201);
    const fileId = (saved.json() as Upload).file.id;
    expect(await t.db.select().from(driveContentJobs).where(eq(driveContentJobs.fileId, fileId))).toMatchObject([{ status: "queued" }]);
  });
});

