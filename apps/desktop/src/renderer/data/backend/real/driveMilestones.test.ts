import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { liveDriveMilestones, liveServiceAccount } from "./driveMilestones";
import { installFakeServer, PROJECT_ID } from "./fakeServer";
import { folderLinkOf } from "./driveGoogle";
import { toMilestone } from "./statuses";

// Sviluppo prodotti, fetta 5 nella build app: il service account, la madre e il
// modello del progetto, la cartella del traguardo — le rotte, i corpi, e i
// rifiuti del server nella forma delle pagine (uno per codice).

const MILESTONE_ID = "33333333-3333-4333-8333-333333333333";
const LINK_ID = "44444444-4444-4444-8444-444444444444";
const settingsPath = `/api/projects/${PROJECT_ID}/drive/settings`;
const folderPath = `/api/projects/${PROJECT_ID}/milestones/${MILESTONE_ID}/drive-folder`;
const SA_PATH = "/api/settings/google-service-account";
const folder = { linkId: LINK_ID, name: "Spring", url: "https://drive.google.com/drive/folders/abc", viaServiceAccount: true };

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("impostazioni Drive del progetto nella build app", () => {
  it("lettura (un server senza l'email del service account: null) e PUT con la patch", async () => {
    const { seen } = installFakeServer({
      [`GET ${settingsPath}`]: { body: { parentFolder: null, subfolders: [], serviceAccount: { configured: false } } },
      [`PUT ${settingsPath}`]: {
        body: { parentFolder: { id: "0Abc1234567", name: "Projects", url: "https://drive.google.com/drive/folders/0Abc1234567" }, subfolders: ["Analysis"], serviceAccount: { configured: true, email: "sa@x.iam.gserviceaccount.com" } },
      },
    });
    expect(await liveDriveMilestones.getProjectDriveSettings!(PROJECT_ID)).toEqual({
      ok: true,
      settings: { parentFolder: null, subfolders: [], serviceAccount: { configured: false, email: null } },
    });
    expect(await liveDriveMilestones.updateProjectDriveSettings!(PROJECT_ID, { parentFolder: "https://drive.google.com/drive/folders/0Abc1234567", subfolders: ["Analysis"] })).toMatchObject({
      ok: true,
      settings: { parentFolder: { name: "Projects" }, subfolders: ["Analysis"], serviceAccount: { configured: true } },
    });
    expect(seen.at(-1)).toMatchObject({ method: "PUT", path: settingsPath, body: { parentFolder: "https://drive.google.com/drive/folders/0Abc1234567", subfolders: ["Analysis"] } });
  });

  it.each([
    [409, "parent_not_shared_drive"],
    [409, "parent_unreachable"],
    [409, "service_account_missing"],
    [400, "invalid_folder_link"],
    [502, "token_failed"],
  ])("un %i `%s` resta il suo codice", async (status, code) => {
    installFakeServer({ [`PUT ${settingsPath}`]: { status, body: { code, message: "x" } } });
    expect(await liveDriveMilestones.updateProjectDriveSettings!(PROJECT_ID, { parentFolder: "x" })).toEqual({ ok: false, error: code });
  });

  it("403 senza permesso; un codice che l'app non conosce è un fallimento generico", async () => {
    installFakeServer({ [`PUT ${settingsPath}`]: { status: 403, body: { code: "forbidden", message: "x" } } });
    expect(await liveDriveMilestones.updateProjectDriveSettings!(PROJECT_ID, { subfolders: [] })).toEqual({ ok: false, error: "forbidden" });
    installFakeServer({ [`PUT ${settingsPath}`]: { status: 409, body: { code: "something_new", message: "x" } } });
    expect(await liveDriveMilestones.updateProjectDriveSettings!(PROJECT_ID, { subfolders: [] })).toEqual({ ok: false, error: "failed" });
  });
});

describe("la cartella del traguardo nella build app", () => {
  it("crea (201), lega, slega: le rotte e i corpi", async () => {
    const { seen } = installFakeServer({
      [`POST ${folderPath}`]: { status: 201, body: { folder, existing: false } },
      [`PUT ${folderPath}`]: { body: { ...folder, viaServiceAccount: false } },
      [`DELETE ${folderPath}`]: { status: 204 },
    });
    expect(await liveDriveMilestones.createMilestoneFolder!(PROJECT_ID, MILESTONE_ID)).toEqual({ ok: true, folder, existing: false });
    expect(await liveDriveMilestones.setMilestoneFolder!(PROJECT_ID, MILESTONE_ID, LINK_ID)).toEqual({ ok: true, folder: { ...folder, viaServiceAccount: false } });
    expect(seen.at(-1)).toMatchObject({ method: "PUT", body: { folderLinkId: LINK_ID } });
    expect(await liveDriveMilestones.unsetMilestoneFolder!(PROJECT_ID, MILESTONE_ID)).toEqual({ ok: true });
    expect(seen.map((r) => r.method)).toEqual(["POST", "PUT", "DELETE"]);
  });

  it.each([
    [409, "parent_not_set"],
    [409, "milestone_has_folder"],
    [409, "creation_in_progress"],
    [502, "google_failed"],
  ])("un %i `%s` resta il suo codice", async (status, code) => {
    installFakeServer({ [`POST ${folderPath}`]: { status, body: { code, message: "x" } } });
    expect(await liveDriveMilestones.createMilestoneFolder!(PROJECT_ID, MILESTONE_ID)).toEqual({ ok: false, error: code });
  });

  it("una cartella collegata dice il traguardo legato (nome compreso); un server di prima non lo dice", () => {
    const base = { id: LINK_ID, projectId: PROJECT_ID, name: "Spring", googleFolderId: "abc", linkedAt: "2026-12-18T10:00:00.000Z" };
    expect(folderLinkOf({ ...base, milestoneId: MILESTONE_ID, milestoneName: "Spring campaign", viaServiceAccount: true })).toMatchObject({
      milestoneId: MILESTONE_ID,
      milestoneName: "Spring campaign",
      viaServiceAccount: true,
    });
    expect(folderLinkOf(base)).toMatchObject({ milestoneId: null, milestoneName: null, viaServiceAccount: false });
  });

  it("un `parent_in_use` del PUT delle impostazioni resta il suo codice", async () => {
    installFakeServer({ [`PUT ${settingsPath}`]: { status: 409, body: { code: "parent_in_use", message: "x" } } });
    expect(await liveDriveMilestones.updateProjectDriveSettings!(PROJECT_ID, { parentFolder: "x" })).toEqual({ ok: false, error: "parent_in_use" });
  });

  it("una creazione con la cartella già presente (200, `existing`)", async () => {
    installFakeServer({ [`POST ${folderPath}`]: { status: 200, body: { folder: { ...folder, viaServiceAccount: false }, existing: true } } });
    expect(await liveDriveMilestones.createMilestoneFolder!(PROJECT_ID, MILESTONE_ID)).toEqual({ ok: true, folder: { ...folder, viaServiceAccount: false }, existing: true });
  });

  it("il traguardo letto porta la cartella; uno di un server di prima no", () => {
    const base = { id: MILESTONE_ID, projectId: PROJECT_ID, name: "Spring", description: null, dueDate: null, status: "open" };
    expect(toMilestone({ ...base, driveFolder: { linkId: LINK_ID, name: "Spring", url: folder.url } }).driveFolder).toEqual({ ...folder, viaServiceAccount: false });
    expect(toMilestone(base)).not.toHaveProperty("driveFolder");
  });
});

describe("il service account nella build app", () => {
  it("lettura: chi l'ha impostato con la sua email; impostarla manda la chiave; toglierla", async () => {
    const { seen } = installFakeServer({
      [`GET ${SA_PATH}`]: { body: { configured: true, email: "sa@x.iam.gserviceaccount.com", configuredAt: "2026-12-18T10:00:00.000Z", configuredBy: { id: "u1", email: "admin@example.com" } } },
      [`PUT ${SA_PATH}`]: { body: { configured: true, email: "sa@x.iam.gserviceaccount.com", configuredAt: "2026-12-18T10:00:00.000Z", configuredBy: null } },
      [`DELETE ${SA_PATH}`]: { status: 204 },
    });
    expect(await liveServiceAccount.getGoogleServiceAccount!()).toEqual({
      configured: true,
      email: "sa@x.iam.gserviceaccount.com",
      configuredAt: "2026-12-18T10:00:00.000Z",
      configuredBy: { id: "u1", label: "admin@example.com" },
    });
    expect(await liveServiceAccount.setGoogleServiceAccount!(' {"type":"service_account"} ')).toMatchObject({ ok: true, serviceAccount: { configured: true } });
    expect(seen.at(-1)).toMatchObject({ method: "PUT", body: { key: '{"type":"service_account"}' } });
    expect(await liveServiceAccount.removeGoogleServiceAccount!()).toEqual({ ok: true });
  });

  it("la riconferma, `invalid_key` e `token_failed` nella forma delle scritture d'istanza", async () => {
    installFakeServer({ [`PUT ${SA_PATH}`]: { status: 403, body: { code: "reauth_required", message: "x" } } });
    expect(await liveServiceAccount.setGoogleServiceAccount!("{}")).toEqual({ ok: false, error: "reauth_required" });
    for (const code of ["invalid_key", "token_failed"]) {
      installFakeServer({ [`PUT ${SA_PATH}`]: { status: 400, body: { code, message: "x" } } });
      expect(await liveServiceAccount.setGoogleServiceAccount!("{}")).toEqual({ ok: false, error: "invalid", reason: code });
    }
  });
});
