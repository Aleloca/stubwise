import { beforeEach, describe, expect, it } from "vitest";
import { deleteMilestone, drive, instance, listMilestones, resetApi, setLatency } from "../api";
import { markReauthenticated } from "../auth/reauth";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";

// Sviluppo prodotti, fetta 5 nel prototipo: il service account dell'istanza,
// la madre e il modello del progetto, la cartella del traguardo. Gli stessi
// casi del server (`google-service-account.test.ts`, `drive-milestones.test.ts`).

const MKX = "prj-mkx";
const AUD = "prj-aud";
const ROBERTA = "p-roberta"; // full admin
const LEAD = "p-laura";
const DEV = "p-marco";
const SPRING = "ms-mkx-1"; // ha la cartella collegata a mano (seme)
const SHOWROOM = "ms-mkx-2"; // senza cartella
const SHARED_LINK = "https://drive.google.com/drive/u/0/folders/0AStwSharedDeliveries01?usp=sharing";
const KEY = JSON.stringify({
  type: "service_account",
  client_email: "new-sa@acme.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
});

const as = (personId: string) => setSessionPersonId(personId);
let seeded = 0;
const entries = (kind?: string) => state.changelog.slice(seeded).filter((e) => !kind || e.kind === kind);

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LEAD, MKX, "project_lead");
  grantProjectRole(DEV, MKX, "developer");
  as(LEAD);
  seeded = state.changelog.length;
});

describe("il service account dell'istanza", () => {
  it("la lettura dice email, quando e chi, mai la chiave; senza `integrations.manage` è forbidden", async () => {
    as(ROBERTA);
    const view = await instance.getGoogleServiceAccount();
    expect(view).toMatchObject({ configured: true, email: state.serviceAccount!.email, configuredBy: { id: ROBERTA } });
    expect(JSON.stringify(view)).not.toMatch(/PRIVATE KEY/);
    as(DEV);
    await expect(instance.getGoogleServiceAccount()).rejects.toThrow("forbidden");
  });

  it("impostarla chiede la riconferma; una chiave che non è di un service account è `invalid_key` prima", async () => {
    as(ROBERTA);
    expect(await instance.setGoogleServiceAccount("{ nope")).toEqual({ ok: false, error: "invalid", reason: "invalid_key" });
    expect(await instance.setGoogleServiceAccount(JSON.stringify({ type: "authorized_user" }))).toMatchObject({ reason: "invalid_key" });
    const before = state.serviceAccount!.email;
    expect(await instance.setGoogleServiceAccount(KEY)).toEqual({ ok: false, error: "reauth_required" });
    expect(state.serviceAccount!.email).toBe(before);
    markReauthenticated(ROBERTA);
    const r = await instance.setGoogleServiceAccount(KEY);
    expect(r).toMatchObject({ ok: true, serviceAccount: { configured: true, email: "new-sa@acme.iam.gserviceaccount.com" } });
    expect(JSON.stringify(state.serviceAccount)).not.toMatch(/PRIVATE KEY/);
    expect(entries("google_service_account.configured")).toHaveLength(1);
  });

  it("toglierla (con la riconferma): le impostazioni del progetto lo dicono, e le cartelle nuove non si creano", async () => {
    as(ROBERTA);
    markReauthenticated(ROBERTA);
    expect(await instance.removeGoogleServiceAccount()).toEqual({ ok: true });
    expect(state.serviceAccount).toBeNull();
    expect(entries("google_service_account.removed")).toHaveLength(1);
    as(LEAD);
    const s = await drive.getProjectDriveSettings(MKX);
    expect(s.ok && s.settings.serviceAccount).toEqual({ configured: false, email: null });
    expect(await drive.createMilestoneFolder(MKX, SHOWROOM)).toEqual({ ok: false, error: "service_account_missing" });
  });
});

describe("la madre e il modello del progetto", () => {
  it("li legge chi vede il progetto (madre col link); un progetto invisibile è not_found", async () => {
    as(DEV);
    const r = await drive.getProjectDriveSettings(MKX);
    expect(r).toMatchObject({
      ok: true,
      settings: {
        parentFolder: { id: "0AMkxSharedProjects2026", name: "MKX – Projects", url: "https://drive.google.com/drive/folders/0AMkxSharedProjects2026" },
        subfolders: ["Analysis", "Briefs", "Deliverables"],
        serviceAccount: { configured: true },
      },
    });
    as("p-sara"); // non vede AUD
    expect(await drive.getProjectDriveSettings(AUD)).toEqual({ ok: false, error: "not_found" });
  });

  it("la madre si incolla in ogni forma del link e si verifica col service account; il registro lo scrive", async () => {
    const r = await drive.updateProjectDriveSettings(MKX, { parentFolder: SHARED_LINK });
    expect(r).toMatchObject({ ok: true, settings: { parentFolder: { id: "0AStwSharedDeliveries01", name: "STW – Deliveries" } } });
    expect(entries("project.drive_settings_changed")).toHaveLength(1);
    // Lo stesso valore di nuovo: niente scritto.
    await drive.updateProjectDriveSettings(MKX, { parentFolder: "0AStwSharedDeliveries01" });
    expect(entries("project.drive_settings_changed")).toHaveLength(1);
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: null })).toMatchObject({ ok: true, settings: { parentFolder: null } });
  });

  it.each([
    ["un link che non è una cartella", "https://example.com/folders/0AStwSharedDeliveries01", "invalid_folder_link"],
    ["una cartella che il service account non raggiunge", "1UnknownFolderId99999", "parent_unreachable"],
    ["una cartella fuori da un Drive condiviso", "1PersonalNotesFolder001", "parent_not_shared_drive"],
  ])("%s: rifiutata e niente cambia", async (_what, link, error) => {
    const before = JSON.stringify(state.projectDriveSettings);
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: link })).toEqual({ ok: false, error });
    expect(JSON.stringify(state.projectDriveSettings)).toBe(before);
    expect(entries()).toHaveLength(0);
  });

  it("una patch identica non riverifica la madre e non scrive il registro; la stessa madre non si riverifica nemmeno cambiando le sottocartelle", async () => {
    // Senza service account una verifica fallirebbe: se passa, non è stata fatta.
    state.serviceAccount = null;
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: "0AMkxSharedProjects2026", subfolders: ["Analysis", "Briefs", "Deliverables"] })).toMatchObject({ ok: true });
    expect(entries()).toHaveLength(0);
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: "https://drive.google.com/drive/folders/0AMkxSharedProjects2026", subfolders: ["Analysis"] })).toMatchObject({
      ok: true,
      settings: { subfolders: ["Analysis"] },
    });
    expect(entries("project.drive_settings_changed")).toHaveLength(1);
  });

  it("`parent_in_use`: una cartella collegata a un progetto (qualunque) o la madre di un altro progetto", async () => {
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: "gfolder-aud-cliente" })).toEqual({ ok: false, error: "parent_in_use" });
    state.projectDriveSettings.push({ projectId: AUD, parentFolderId: "0AStwSharedDeliveries01", parentFolderName: "STW – Deliveries", subfolders: [] });
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: "0AStwSharedDeliveries01" })).toEqual({ ok: false, error: "parent_in_use" });
    expect(entries()).toHaveLength(0);
  });

  it("senza service account la madre non si verifica: service_account_missing", async () => {
    state.serviceAccount = null;
    expect(await drive.updateProjectDriveSettings(MKX, { parentFolder: SHARED_LINK })).toEqual({ ok: false, error: "service_account_missing" });
  });

  it("il modello: la regola condivisa, con l'errore e la riga; i nomi puliti dagli spazi", async () => {
    expect(await drive.updateProjectDriveSettings(MKX, { subfolders: ["Analysis", "analysis"] })).toEqual({
      ok: false,
      error: "invalid_subfolders",
      subfolderError: "duplicate_name",
      index: 1,
    });
    expect(await drive.updateProjectDriveSettings(MKX, { subfolders: Array.from({ length: 21 }, (_, i) => `F${i}`) })).toMatchObject({ subfolderError: "too_many" });
    expect(await drive.updateProjectDriveSettings(MKX, { subfolders: ["a/b"] })).toMatchObject({ subfolderError: "slash_in_name", index: 0 });
    expect(await drive.updateProjectDriveSettings(MKX, { subfolders: [" Budget ", "Media"] })).toMatchObject({ ok: true, settings: { subfolders: ["Budget", "Media"] } });
  });

  it("scriverli chiede `project.settings.manage` (D7)", async () => {
    as(DEV);
    expect(await drive.updateProjectDriveSettings(MKX, { subfolders: [] })).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("la cartella del traguardo", () => {
  it("il traguardo la porta a lettura (derivata); uno senza no", async () => {
    const list = await listMilestones(MKX);
    expect(list.find((m) => m.id === SPRING)?.driveFolder).toMatchObject({ linkId: "fl-mkx-primavera", name: "MKX – Campagna primavera", viaServiceAccount: false });
    expect(list.find((m) => m.id === SHOWROOM)).not.toHaveProperty("driveFolder");
  });

  it("crea: col nome del traguardo, nella madre, con le sottocartelle del modello; legata e nel registro (via button)", async () => {
    const r = await drive.createMilestoneFolder(MKX, SHOWROOM);
    expect(r).toMatchObject({ ok: true, existing: false, folder: { name: "Showroom event", viaServiceAccount: true } });
    const link = state.folderLinks.find((l) => l.milestoneId === SHOWROOM)!;
    expect(link).toMatchObject({ projectId: MKX, viaServiceAccount: true, linkedById: LEAD });
    const created = state.serviceAccountFolders.find((f) => f.googleFolderId === link.googleFolderId)!;
    expect(created.parentId).toBe("0AMkxSharedProjects2026");
    expect(state.serviceAccountFolders.filter((f) => f.parentId === link.googleFolderId).map((f) => f.name)).toEqual(["Analysis", "Briefs", "Deliverables"]);
    expect(entries("drive.folder_created")).toEqual([expect.objectContaining({ params: { via: "button", milestone: "Showroom event" } })]);
    // Una per traguardo: rifatta, risponde con quella che c'è (come il 200 del server), senza crearne un'altra.
    const links = state.folderLinks.length;
    expect(await drive.createMilestoneFolder(MKX, SHOWROOM)).toMatchObject({ ok: true, existing: true, folder: { linkId: link.id, viaServiceAccount: true } });
    expect(state.folderLinks.length).toBe(links);
    expect(entries("drive.folder_created")).toHaveLength(1);
  });

  it("su un traguardo con una cartella collegata a mano: `existing` con la sua `viaServiceAccount` vera (false)", async () => {
    expect(await drive.createMilestoneFolder(MKX, SPRING)).toMatchObject({ ok: true, existing: true, folder: { linkId: "fl-mkx-primavera", viaServiceAccount: false } });
    expect(entries("drive.folder_created")).toHaveLength(0);
  });

  it("le cartelle collegate dicono il traguardo a cui sono legate, col nome", async () => {
    const links = await drive.listFolderLinks(MKX);
    expect(links.find((l) => l.id === "fl-mkx-primavera")).toMatchObject({ milestoneId: SPRING, milestoneName: "Spring campaign", viaServiceAccount: false });
    await drive.unsetMilestoneFolder(MKX, SPRING);
    expect((await drive.listFolderLinks(MKX)).find((l) => l.id === "fl-mkx-primavera")).toMatchObject({ milestoneId: null, milestoneName: null });
  });

  it("senza madre `parent_not_set`; senza `drive.manage` forbidden; un traguardo d'altri not_found — e niente nasce", async () => {
    const links = state.folderLinks.length;
    state.projectDriveSettings = state.projectDriveSettings.filter((s) => s.projectId !== MKX);
    expect(await drive.createMilestoneFolder(MKX, SHOWROOM)).toEqual({ ok: false, error: "parent_not_set" });
    as(DEV);
    expect(await drive.createMilestoneFolder(MKX, SHOWROOM)).toEqual({ ok: false, error: "forbidden" });
    as(LEAD);
    expect(await drive.createMilestoneFolder(MKX, "ms-aud-1")).toEqual({ ok: false, error: "not_found" });
    expect(state.folderLinks.length).toBe(links);
  });

  it("lega, sposta e slega una cartella già collegata (D10); slegare la lascia collegata al progetto", async () => {
    // Sposta la cartella della primavera sullo showroom.
    expect(await drive.setMilestoneFolder(MKX, SHOWROOM, "fl-mkx-primavera")).toMatchObject({ ok: true, folder: { linkId: "fl-mkx-primavera" } });
    const list = await listMilestones(MKX);
    expect(list.find((m) => m.id === SPRING)).not.toHaveProperty("driveFolder");
    expect(list.find((m) => m.id === SHOWROOM)?.driveFolder?.linkId).toBe("fl-mkx-primavera");
    expect(entries("drive.folder_milestone_set")).toHaveLength(1);
    // Un traguardo che ne ha già un'altra non ne prende una seconda.
    await drive.createMilestoneFolder(MKX, SPRING);
    expect(await drive.setMilestoneFolder(MKX, SPRING, "fl-mkx-primavera")).toEqual({ ok: false, error: "milestone_has_folder" });
    // Slega.
    expect(await drive.unsetMilestoneFolder(MKX, SHOWROOM)).toEqual({ ok: true });
    expect(state.folderLinks.find((l) => l.id === "fl-mkx-primavera")).toMatchObject({ projectId: MKX, milestoneId: null });
    expect(entries("drive.folder_milestone_unset")).toHaveLength(1);
    // Una cartella di un altro progetto non si lega.
    expect(await drive.setMilestoneFolder(MKX, SHOWROOM, "fl-aud-cliente")).toEqual({ ok: false, error: "not_found" });
  });

  it("eliminare il traguardo lascia la cartella collegata al progetto, senza traguardo (S4)", async () => {
    await deleteMilestone(SPRING);
    expect(state.folderLinks.find((l) => l.id === "fl-mkx-primavera")).toMatchObject({ projectId: MKX, milestoneId: null });
  });
});
