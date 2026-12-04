import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// Il Drive dei file caricati (area 5, fetta 2): elenco del progetto e globale,
// dettaglio, caricamento, eliminazione, download e anteprima (percorsi dei 302),
// codici F e «Save to Drive» da un allegato della Chat.

const PROJECT = "7f1c2a1e-0000-4000-8000-0000000000b1";
const FILE = "7f1c2a1e-0000-4000-8000-0000000000b2";
const row = {
  id: FILE,
  code: "AUD-F3",
  projectId: PROJECT,
  projectCode: "AUD",
  source: "upload",
  name: "Contratto.pdf",
  mime: "application/pdf",
  type: "pdf",
  sizeBytes: 10,
  addedById: null,
  addedAt: "2026-11-11T10:00:00.000Z",
  opens90d: 2,
  lastOpenedAt: null,
  summaryLine: null,
  permissions: { delete: true, remove: false, hide: false, retry: false },
};

function client(body: unknown, { status = 200 } = {}) {
  const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () =>
    status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  return { c: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof client>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: init?.method ?? "GET", body: init?.body };
};

describe("endpoints drive", () => {
  it("l'elenco del progetto coi filtri, e quello globale", async () => {
    const g = client({ items: [row] });
    expect((await g.c.drive.list(PROJECT, { type: "pdf", q: "contr", sort: "recent" })).items[0]).toMatchObject({ code: "AUD-F3" });
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${PROJECT}/drive/files?type=pdf&q=contr&sort=recent`, method: "GET" });
    await g.c.drive.listAll({ projectId: PROJECT });
    expect(last(g.fetchImpl).url).toBe(`/api/drive/files?projectId=${PROJECT}`);
    await g.c.drive.listAll();
    expect(last(g.fetchImpl).url).toBe("/api/drive/files");
  });

  it("una riga senza i campi con default (un server più vecchio) si legge lo stesso", async () => {
    const bare: Record<string, unknown> = { ...row };
    for (const key of ["opens90d", "lastOpenedAt", "summaryLine", "permissions", "projectCode"]) delete bare[key];
    const g = client({ items: [bare] });
    expect((await g.c.drive.list(PROJECT)).items[0]).toMatchObject({ opens90d: 0, summaryLine: null, permissions: { delete: false } });
  });

  it("dettaglio, eliminazione, codici e i percorsi di download e anteprima", async () => {
    const d = client({ ...row, opensTotal: 4, history: null });
    expect(await d.c.drive.get(FILE)).toMatchObject({ opensTotal: 4, history: null });
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/drive/files/${FILE}`, method: "GET" });
    const r = client({ code: "AUD-F3", projectId: PROJECT, fileId: FILE });
    expect(await r.c.drive.resolveCode("AUD-F3")).toMatchObject({ fileId: FILE });
    expect(last(r.fetchImpl).url).toBe("/api/drive/codes/AUD-F3");
    const x = client(null, { status: 204 });
    await x.c.drive.remove(FILE);
    expect(last(x.fetchImpl)).toMatchObject({ url: `/api/drive/files/${FILE}`, method: "DELETE" });
    expect(x.c.drive.downloadPath(FILE)).toBe(`/api/drive/files/${FILE}/download`);
    expect(x.c.drive.previewPath(FILE)).toBe(`/api/drive/files/${FILE}/preview`);
  });

  it("il caricamento: multipart col campo `file`; «Save to Drive» col progetto quando serve", async () => {
    const u = client({ file: row, keptBoth: true, requestedName: "contratto.pdf" });
    expect(await u.c.drive.upload(PROJECT, new Blob(["x"]), "contratto.pdf")).toMatchObject({ keptBoth: true });
    const sent = last(u.fetchImpl);
    expect(sent).toMatchObject({ url: `/api/projects/${PROJECT}/drive/files`, method: "POST" });
    expect((sent.body as FormData).get("file")).toBeInstanceOf(Blob);
    const s = client({ file: row, requestedName: "a.pdf" });
    expect((await s.c.drive.saveFromChat(FILE, { projectId: PROJECT })).keptBoth).toBe(false);
    expect(last(s.fetchImpl)).toMatchObject({ url: `/api/chat/attachments/${FILE}/save-to-drive`, method: "POST", body: JSON.stringify({ projectId: PROJECT }) });
    await s.c.drive.saveFromChat(FILE);
    expect(last(s.fetchImpl).body).toBe("{}");
  });

  it("«Save to Drive» da un allegato di un'email: per posizione, col progetto", async () => {
    const s = client({ file: row, keptBoth: false, requestedName: "preventivo.pdf" });
    expect((await s.c.drive.saveFromMail("email_triage", FILE, 2, { projectId: PROJECT })).requestedName).toBe("preventivo.pdf");
    expect(last(s.fetchImpl)).toMatchObject({
      url: `/api/me/mail/email_triage/${FILE}/attachments/2/save-to-drive`,
      method: "POST",
      body: JSON.stringify({ projectId: PROJECT }),
    });
  });

  it("«Riprova» (F3.4): POST sul file, risponde con la riga; lo stato del contenuto e lo snippet si leggono", async () => {
    const r = client({ ...row, contentStatus: "pending", snippet: null, permissions: { ...row.permissions, retry: false } });
    expect(await r.c.drive.retry(FILE)).toMatchObject({ id: FILE, contentStatus: "pending" });
    expect(last(r.fetchImpl)).toMatchObject({ url: `/api/drive/files/${FILE}/retry`, method: "POST" });
    const s = client({ items: [{ ...row, contentStatus: "ready", snippet: "la penale scatta" }] });
    expect((await s.c.drive.listAll({ q: "penale" })).items[0]).toMatchObject({ contentStatus: "ready", snippet: "la penale scatta" });
  });
});

describe("endpoints drive: le cartelle (4 dic 2026)", () => {
  const DIR = "7f1c2a1e-0000-4000-8000-0000000000c1";
  const folder = {
    id: DIR,
    projectId: PROJECT,
    parentId: null,
    name: "Contratti",
    createdById: null,
    createdAt: "2026-12-04T10:00:00.000Z",
    permissions: { rename: true, move: true, delete: true },
  };

  it("caricare DENTRO una cartella mette `folderId` nella query, e il form ha il SOLO campo `file`", async () => {
    const u = client({ file: row, keptBoth: false, requestedName: "a.pdf" });
    await u.c.drive.upload(PROJECT, new Blob(["x"]), "a.pdf", { folderId: DIR });
    const sent = last(u.fetchImpl);
    expect(sent).toMatchObject({ url: `/api/projects/${PROJECT}/drive/files?folderId=${DIR}`, method: "POST" });
    expect([...(sent.body as FormData).keys()]).toEqual(["file"]);
  });

  it("il contenuto della radice si chiede senza query; quello di una cartella con `folderId`", async () => {
    const g = client({ folder: null, path: [], folders: [folder], files: [row] });
    const root = await g.c.drive.folderContents(PROJECT, null);
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${PROJECT}/drive/folders/contents`, method: "GET" });
    expect(root.folders[0]).toMatchObject({ name: "Contratti", clientId: null });
    expect(root.files[0]).toMatchObject({ driveFolderId: null, driveFolderPath: null });
    await g.c.drive.folderContents(PROJECT, DIR);
    expect(last(g.fetchImpl).url).toBe(`/api/projects/${PROJECT}/drive/folders/contents?folderId=${DIR}`);
  });

  it("albero, crea, modifica, elimina e sposta un file", async () => {
    const t = client({ items: [folder] });
    expect((await t.c.drive.folders(PROJECT)).items).toHaveLength(1);
    expect(last(t.fetchImpl)).toMatchObject({ url: `/api/projects/${PROJECT}/drive/folders`, method: "GET" });
    const c = client(folder);
    await c.c.drive.createFolder(PROJECT, { parentId: null, name: "Contratti" });
    expect(last(c.fetchImpl)).toMatchObject({ url: `/api/projects/${PROJECT}/drive/folders`, method: "POST", body: JSON.stringify({ parentId: null, name: "Contratti" }) });
    await c.c.drive.updateFolder(DIR, { name: "Accordi" });
    expect(last(c.fetchImpl)).toMatchObject({ url: `/api/drive/folders/${DIR}`, method: "PATCH", body: JSON.stringify({ name: "Accordi" }) });
    const d = client(null, { status: 204 });
    await d.c.drive.deleteFolder(DIR);
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/drive/folders/${DIR}`, method: "DELETE" });
    const m = client({ file: { ...row, driveFolderId: DIR, driveFolderPath: "Contratti" }, keptBoth: true });
    expect(await m.c.drive.moveFile(FILE, DIR)).toMatchObject({ keptBoth: true, file: { driveFolderPath: "Contratti" } });
    expect(last(m.fetchImpl)).toMatchObject({ url: `/api/drive/files/${FILE}`, method: "PATCH", body: JSON.stringify({ folderId: DIR }) });
    await m.c.drive.moveFile(FILE, null);
    expect(last(m.fetchImpl).body).toBe(JSON.stringify({ folderId: null }));
  });
});
