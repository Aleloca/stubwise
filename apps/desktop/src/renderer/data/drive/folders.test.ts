import { beforeEach, describe, expect, it } from "vitest";
import { drive, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { PEOPLE } from "../seed/people";
import { state } from "../store";
import { grantProjectRole } from "../viewer";
import { driveFolderPermissions } from "./folders";

// Le cartelle del Drive nel finto (fetta 1 di clienti e cartelle del Drive,
// 4 dic 2026): gli stessi casi del server (Task 3 del piano), con gli stessi
// rifiuti e i permessi calcolati dalla stessa regola.

const as = (personId: string) => setSessionPersonId(personId);
const AUD = "prj-aud";
const MKX = "prj-mkx";
const LEAD = "p-laura";
const DEV = "p-marco";
const VIEWER = "p-alessia";
const PDF = { mime: "application/pdf", sizeBytes: 10 };

const CONTRATTI = "dfo-aud-contratti";
const CONTRATTI_2026 = "dfo-aud-contratti-2026";
const CLIENTI = "dfo-aud-clienti";

const snapshot = () => JSON.stringify({ files: state.driveFiles, folders: state.driveFolders });

async function rejects(p: Promise<unknown>, message: string): Promise<void> {
  const before = snapshot();
  await expect(p).rejects.toThrow(message);
  expect(snapshot()).toBe(before);
}

const outsider = () =>
  PEOPLE.find((p) => !state.projectsById.get(AUD)!.memberIds.includes(p.id) && !p.isClaude)!.id;
const mkxFolder = () => {
  const f = {
    id: "dfo-mkx-test",
    projectId: MKX,
    parentId: null,
    name: "Campagne",
    clientId: null,
    createdById: "p-giulia",
    createdAt: "2026-11-01T09:00:00Z",
  };
  state.driveFolders.push(f);
  return f.id;
};

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LEAD, AUD, "project_lead");
  grantProjectRole(DEV, AUD, "developer");
  grantProjectRole(VIEWER, AUD, "viewer");
  as(LEAD);
});

describe("cartelle del Drive: leggere", () => {
  it("la radice: le cartelle in ordine di nome e i soli CARICATI della radice (i Google stanno nel loro nodo)", async () => {
    const root = await drive.listDriveFolderContents(AUD, null);
    expect(root.folder).toBeNull();
    expect(root.path).toEqual([]);
    expect(root.folders.map((f) => f.name)).toEqual(["Clienti", "Contratti"]);
    expect(root.files.length).toBeGreaterThan(0);
    for (const f of root.files) {
      expect(f.source).toBe("upload");
      expect(f.driveFolderId).toBeNull();
      expect(f.driveFolderPath).toBeNull();
    }
  });

  it("una sottocartella: il percorso dalla radice e i suoi file col percorso", async () => {
    const c = await drive.listDriveFolderContents(AUD, CONTRATTI_2026);
    expect(c.folder?.name).toBe("2026");
    expect(c.path).toEqual([
      { id: CONTRATTI, name: "Contratti" },
      { id: CONTRATTI_2026, name: "2026" },
    ]);
    expect(c.files.map((f) => f.driveFolderPath)).toEqual(["Contratti/2026"]);
  });

  it("l'elenco dei file del progetto porta il percorso della cartella", async () => {
    const rows = await drive.listDriveFiles({ projectId: AUD, sort: "name" });
    expect(rows.find((r) => r.driveFolderId === CONTRATTI_2026)?.driveFolderPath).toBe("Contratti/2026");
  });

  it("tutto l'albero, per il selettore di «Sposta»", async () => {
    const { items } = await drive.listDriveFolders(AUD);
    // Con le cartelle dei clienti di AUD (fetta 2), sotto «Clienti».
    expect(items.map((f) => f.id).sort()).toEqual(
      [CLIENTI, CONTRATTI, CONTRATTI_2026, "dfo-aud-cl-acme", "dfo-aud-cl-borsa"].sort(),
    );
  });

  it("un Viewer vede le cartelle ma non ne crea", async () => {
    as(VIEWER);
    expect((await drive.listDriveFolderContents(AUD, null)).folders).toHaveLength(2);
    await rejects(drive.createDriveFolder(AUD, { parentId: null, name: "Nuova" }), "forbidden");
  });

  it("un non membro riceve not_found su contenuto, creazione, modifica, eliminazione, spostamento", async () => {
    as(outsider());
    await rejects(drive.listDriveFolderContents(AUD, null), "not_found");
    await rejects(drive.createDriveFolder(AUD, { parentId: null, name: "x" }), "not_found");
    await rejects(drive.updateDriveFolder(CLIENTI, { name: "x" }), "not_found");
    await rejects(drive.deleteDriveFolder(CLIENTI), "not_found");
    await rejects(drive.moveDriveFile("drv-aud-2", null), "not_found");
  });
});

describe("cartelle del Drive: scrivere", () => {
  it("crea una cartella; un nome già fra le sorelle (senza maiuscole) è name_taken, vuoto è name", async () => {
    const f = await drive.createDriveFolder(AUD, { parentId: CONTRATTI, name: "  Firmati  " });
    expect(f).toMatchObject({ parentId: CONTRATTI, name: "Firmati", projectId: AUD, createdById: LEAD });
    await rejects(drive.createDriveFolder(AUD, { parentId: CONTRATTI, name: "firmati" }), "invalid: name_taken");
    await rejects(drive.createDriveFolder(AUD, { parentId: null, name: "   " }), "invalid: name");
    // Stesso nome sotto un altro padre: si può.
    await drive.createDriveFolder(AUD, { parentId: CLIENTI, name: "Firmati" });
  });

  it("carica DENTRO una cartella: la riga ha la cartella e il percorso", async () => {
    const [r] = await drive.uploadFiles(AUD, [{ name: "a.pdf", ...PDF }], { driveFolderId: CONTRATTI });
    expect(r!.file).toMatchObject({ driveFolderId: CONTRATTI, driveFolderPath: "Contratti", name: "a.pdf" });
  });

  it("stesso nome in due cartelle: nessun (2); spostarlo nella cartella dell'altro dà keptBoth e «a (2).pdf»", async () => {
    const [a] = await drive.uploadFiles(AUD, [{ name: "a.pdf", ...PDF }], { driveFolderId: CONTRATTI });
    const [b] = await drive.uploadFiles(AUD, [{ name: "a.pdf", ...PDF }], { driveFolderId: CLIENTI });
    expect(b!.file!.name).toBe("a.pdf");
    // Alla radice c'è un Google con un nome qualunque: non conta, contano solo i caricati della cartella.
    const moved = await drive.moveDriveFile(b!.file!.id, CONTRATTI);
    expect(moved.keptBoth).toBe(true);
    expect(moved.file).toMatchObject({ name: "a (2).pdf", driveFolderId: CONTRATTI });
    expect(a!.file!.name).toBe("a.pdf");
    const back = await drive.moveDriveFile(b!.file!.id, null);
    expect(back).toMatchObject({ keptBoth: false, file: { driveFolderId: null, driveFolderPath: null } });
  });

  it("una cartella di un altro progetto come destinazione è not_found, e niente cambia", async () => {
    const other = mkxFolder();
    await rejects(drive.createDriveFolder(AUD, { parentId: other, name: "x" }), "not_found");
    await rejects(drive.uploadFiles(AUD, [{ name: "z.pdf", ...PDF }], { driveFolderId: other }), "not_found");
    await rejects(drive.moveDriveFile("drv-aud-2", other), "not_found");
    await rejects(drive.updateDriveFolder(CLIENTI, { parentId: other }), "not_found");
  });

  it("una cartella eliminata come destinazione è not_found", async () => {
    const f = await drive.createDriveFolder(AUD, { parentId: null, name: "Vuota" });
    await drive.deleteDriveFolder(f.id);
    await rejects(drive.moveDriveFile("drv-aud-2", f.id), "not_found");
    await rejects(drive.createDriveFolder(AUD, { parentId: f.id, name: "x" }), "not_found");
  });

  it("spostare una cartella dentro sé stessa o una sua discendente è invalid_move", async () => {
    await rejects(drive.updateDriveFolder(CONTRATTI, { parentId: CONTRATTI_2026 }), "invalid: invalid_move");
    await rejects(drive.updateDriveFolder(CONTRATTI, { parentId: CONTRATTI }), "invalid: invalid_move");
    const moved = await drive.updateDriveFolder(CONTRATTI_2026, { parentId: CLIENTI });
    expect(moved.parentId).toBe(CLIENTI);
    expect((await drive.listDriveFolderContents(AUD, CONTRATTI_2026)).path.map((p) => p.name)).toEqual([
      "Clienti",
      "2026",
    ]);
  });

  it("rinominare in un nome già fra le sorelle di destinazione è name_taken", async () => {
    await rejects(drive.updateDriveFolder(CLIENTI, { name: "contratti" }), "invalid: name_taken");
    const sub = await drive.createDriveFolder(AUD, { parentId: CLIENTI, name: "Contratti" });
    await rejects(drive.updateDriveFolder(sub.id, { parentId: null }), "invalid: name_taken");
  });

  it("eliminare una cartella non vuota è folder_not_empty; vuota sparisce dall'elenco", async () => {
    await rejects(drive.deleteDriveFolder(CONTRATTI), "invalid: folder_not_empty"); // ha «2026»
    await rejects(drive.deleteDriveFolder(CONTRATTI_2026), "invalid: folder_not_empty"); // ha un file
    const f = await drive.createDriveFolder(AUD, { parentId: null, name: "Vuota" });
    await drive.deleteDriveFolder(f.id);
    expect((await drive.listDriveFolders(AUD)).items.map((x) => x.id)).not.toContain(f.id);
  });
});

describe("cartelle del Drive: permessi", () => {
  it("un Developer rinomina la SUA cartella vuota; non quella altrui né la sua con un file altrui; il Project Lead sì", async () => {
    as(DEV);
    const mine = await drive.createDriveFolder(AUD, { parentId: null, name: "Mia" });
    expect(mine.permissions).toEqual({ rename: true, move: true, delete: true });
    await drive.updateDriveFolder(mine.id, { name: "Mia 2" });
    const clienti = (await drive.listDriveFolderContents(AUD, null)).folders.find((f) => f.id === CLIENTI)!;
    expect(clienti.permissions).toEqual({ rename: false, move: false, delete: false });
    await rejects(drive.updateDriveFolder(CLIENTI, { name: "x" }), "forbidden");

    // Un file altrui dentro la sua cartella: non è più tutta sua.
    as(LEAD);
    await drive.uploadFiles(AUD, [{ name: "lead.pdf", ...PDF }], { driveFolderId: mine.id });
    as(DEV);
    const after = (await drive.listDriveFolderContents(AUD, null)).folders.find((f) => f.id === mine.id)!;
    expect(after.permissions.rename).toBe(false);
    await rejects(drive.updateDriveFolder(mine.id, { name: "Mia 3" }), "forbidden");

    as(LEAD);
    await drive.updateDriveFolder(mine.id, { name: "Del lead" });
    expect(driveFolderPermissions(LEAD, state.driveFolders.find((f) => f.id === CLIENTI)!)).toEqual({
      rename: true,
      move: true,
      delete: true,
    });
  });

  it("spostare un file: il proprio con drive.upload, quello altrui con drive.manage; un Google no", async () => {
    as(DEV);
    const [own] = await drive.uploadFiles(AUD, [{ name: "mio.pdf", ...PDF }]);
    expect(own!.file!.permissions.move).toBe(true);
    await drive.moveDriveFile(own!.file!.id, CONTRATTI);
    const others = (await drive.listDriveFolderContents(AUD, null)).files.find((f) => f.addedById !== DEV)!;
    expect(others.permissions.move).toBe(false);
    await rejects(drive.moveDriveFile(others.id, CONTRATTI), "forbidden");

    as(LEAD);
    expect((await drive.listDriveFolderContents(AUD, null)).files.every((f) => f.permissions.move)).toBe(true);
    const googleRow = (await drive.listDriveFiles({ projectId: AUD, sort: "name" })).find((f) => f.source === "google")!;
    expect(googleRow.permissions.move).toBe(false);
    await rejects(drive.moveDriveFile(googleRow.id, CONTRATTI), "invalid: invalid_move");
  });

  it("un Viewer non sposta nemmeno un file suo (senza drive.upload)", async () => {
    const [own] = await drive.uploadFiles(AUD, [{ name: "v.pdf", ...PDF }]);
    state.driveFiles.find((f) => f.id === own!.file!.id)!.addedById = VIEWER;
    as(VIEWER);
    const row = (await drive.listDriveFolderContents(AUD, null)).files.find((f) => f.id === own!.file!.id)!;
    expect(row.permissions.move).toBe(false);
    await rejects(drive.moveDriveFile(row.id, CONTRATTI), "forbidden");
  });
});

describe("cartelle del Drive: alla pari col server (review della fetta 1)", () => {
  it("alla radice il nome conta anche i riferimenti Google, senza maiuscole", async () => {
    const google = state.driveFiles.find((f) => f.projectId === AUD && f.source === "google")!;
    const [same] = await drive.uploadFiles(AUD, [{ name: google.name.toUpperCase(), ...PDF }]);
    expect(same!.file!.name).not.toBe(google.name.toUpperCase());
    expect(same!.file!.name).toMatch(/\(2\)/);
    // Dentro una cartella i Google non ci sono: il nome resta.
    const [inside] = await drive.uploadFiles(AUD, [{ name: google.name, ...PDF }], { driveFolderId: CONTRATTI });
    expect(inside!.file!.name).toBe(google.name);
    // Senza maiuscole anche fra caricati.
    await drive.uploadFiles(AUD, [{ name: "Doc.pdf", ...PDF }], { driveFolderId: CLIENTI });
    const [again] = await drive.uploadFiles(AUD, [{ name: "doc.PDF", ...PDF }], { driveFolderId: CLIENTI });
    expect(again!.file!.name).toBe("doc (2).PDF");
  });

  it("l'ordine dei controlli come il server: prima il permesso, poi la destinazione", async () => {
    as(VIEWER);
    await rejects(drive.createDriveFolder(AUD, { parentId: "dfo-nope", name: "x" }), "forbidden");
    as(DEV);
    // Una cartella altrui verso una destinazione che non c'è: forbidden, non not_found.
    await rejects(drive.updateDriveFolder(CLIENTI, { parentId: "dfo-nope" }), "forbidden");
    // Un file altrui verso una cartella che non c'è: forbidden.
    const others = state.driveFiles.find((f) => f.projectId === AUD && f.source === "upload" && f.addedById !== DEV)!;
    await rejects(drive.moveDriveFile(others.id, "dfo-nope"), "forbidden");
    // Un riferimento Google: invalid_move prima di tutto (come il server).
    const google = state.driveFiles.find((f) => f.projectId === AUD && f.source === "google")!;
    await rejects(drive.moveDriveFile(google.id, "dfo-nope"), "invalid: invalid_move");
  });

  it("un nome con «/» si ripulisce come quello di un file: l'ultimo segmento", async () => {
    const f = await drive.createDriveFolder(AUD, { parentId: null, name: "Clienti/Acme" });
    expect(f.name).toBe("Acme");
    const r = await drive.updateDriveFolder(f.id, { name: "a\\b\u202Ec" });
    expect(r.name).toBe("bc");
  });

  it("le cartelle per nome come il server: minuscolo e per codice, non per lingua", async () => {
    await drive.createDriveFolder(AUD, { parentId: null, name: "éclair" });
    await drive.createDriveFolder(AUD, { parentId: null, name: "Zeta" });
    const names = (await drive.listDriveFolderContents(AUD, null)).folders.map((f) => f.name);
    expect(names).toEqual(["Clienti", "Contratti", "Zeta", "éclair"]);
  });
});

describe("cartelle del Drive: profondità e contenuto lungo (review della fetta 1)", () => {
  /** Una catena di cartelle nuove dalla radice: la prima al livello 1. */
  async function chain(levels: number, parentId: string | null = null): Promise<string> {
    let parent = parentId;
    for (let i = 1; i <= levels; i++) parent = (await drive.createDriveFolder(AUD, { parentId: parent, name: `L${i}` })).id;
    return parent!;
  }

  it("creare oltre il livello 32 è too_deep; al 32 si può", async () => {
    const deepest = await chain(31);
    const l32 = await drive.createDriveFolder(AUD, { parentId: deepest, name: "L32" });
    await rejects(drive.createDriveFolder(AUD, { parentId: l32.id, name: "L33" }), "invalid: too_deep");
  });

  it("spostare: profondità del nuovo padre più l'altezza del sottoalbero", async () => {
    const at30 = await chain(30);
    // «Contratti» ha «2026» sotto: altezza 2. Sotto il livello 30 finirebbe al 32: si può.
    await drive.updateDriveFolder(CONTRATTI, { parentId: at30 });
    // Con un livello in più sotto «2026» l'altezza è 3: al 33 no.
    await drive.updateDriveFolder(CONTRATTI, { parentId: null });
    await drive.createDriveFolder(AUD, { parentId: CONTRATTI_2026, name: "Q1" });
    await rejects(drive.updateDriveFolder(CONTRATTI, { parentId: at30 }), "invalid: too_deep");
  });

  it("oltre 500 file il contenuto ne porta i primi 500 per nome, e lo dice", async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ name: `f${String(i).padStart(3, "0")}.pdf`, ...PDF }));
    await drive.uploadFiles(AUD, many, { driveFolderId: CLIENTI });
    const c = await drive.listDriveFolderContents(AUD, CLIENTI);
    expect(c.truncated).toBe(true);
    expect(c.files).toHaveLength(500);
    expect((await drive.listDriveFolderContents(AUD, CONTRATTI_2026)).truncated).toBe(false);
  });
});

