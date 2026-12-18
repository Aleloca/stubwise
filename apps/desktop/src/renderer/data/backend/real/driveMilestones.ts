import { ApiError } from "@stubwise/api-client";
import type * as Fake from "../../api";
import type {
  DriveSettingsError,
  DriveSettingsResult,
  MilestoneFolderError,
  MilestoneFolderResult,
  ProjectDriveSettingsView,
} from "../../drive/milestoneFolders";
import type { GoogleServiceAccountView } from "../../instance/google";
import type { InstanceResult } from "../../instance/types";
import type { MilestoneDriveFolder } from "../../types";
import { appClient } from "./client";

// Sviluppo prodotti, fetta 5 nella build app: il service account Google
// dell'istanza (`/api/settings/google-service-account`), la madre e il
// modello del progetto (`/api/projects/:id/drive/settings`) e la cartella del
// traguardo (`/api/projects/:id/milestones/:id/drive-folder`). Le regole e i
// codici sono del server: qui i suoi rifiuti diventano quelli del prototipo
// (`{ ok: false, error: <codice> }`), uno per codice.

type Drive = typeof Fake.drive;
type Instance = typeof Fake.instance;

/* eslint-disable @typescript-eslint/no-explicit-any -- forme del server lette dai Reader */
type Any = any;

const SETTINGS_CODES = new Set<DriveSettingsError>([
  "invalid_folder_link",
  "invalid_subfolders",
  "parent_in_use",
  "service_account_missing",
  "token_failed",
  "parent_missing",
  "parent_not_folder",
  "parent_not_shared_drive",
  "parent_unreachable",
]);

const FOLDER_CODES = new Set<MilestoneFolderError>([
  "parent_not_set",
  "milestone_has_folder",
  "creation_in_progress",
  "google_failed",
  "service_account_missing",
  "token_failed",
  "parent_missing",
  "parent_not_folder",
  "parent_not_shared_drive",
  "parent_unreachable",
]);

/** Un rifiuto del server: il suo codice se è uno di quelli noti, se no per status. */
function codeOf<T extends string>(error: unknown, known: ReadonlySet<T>): T | "forbidden" | "not_found" | "failed" {
  if (!(error instanceof ApiError)) throw error;
  if (error.code && known.has(error.code as T)) return error.code as T;
  if (error.status === 404) return "not_found";
  if (error.status === 403) return "forbidden";
  // Un 4xx o 5xx con un codice che questa app non conosce: un fallimento generico.
  return "failed";
}

const settingsOf = (s: Any): ProjectDriveSettingsView => ({
  parentFolder: s.parentFolder ? { id: s.parentFolder.id, name: s.parentFolder.name, url: s.parentFolder.url } : null,
  subfolders: [...(s.subfolders ?? [])],
  serviceAccount: { configured: s.serviceAccount?.configured === true, email: s.serviceAccount?.email ?? null },
});

const folderOf = (f: Any): MilestoneDriveFolder => ({
  linkId: f.linkId,
  name: f.name,
  url: f.url,
  viaServiceAccount: f.viaServiceAccount === true,
});

async function settingsCall(run: () => Promise<Any>): Promise<DriveSettingsResult> {
  try {
    return { ok: true, settings: settingsOf(await run()) };
  } catch (error) {
    return { ok: false, error: codeOf(error, SETTINGS_CODES) };
  }
}

async function folderCall<T extends object>(run: () => Promise<T>): Promise<MilestoneFolderResult<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (error) {
    return { ok: false, error: codeOf(error, FOLDER_CODES) };
  }
}

export const liveDriveMilestones: Partial<Drive> = {
  getProjectDriveSettings: ((projectId: string) => settingsCall(() => appClient().drive.settings(projectId))) as Drive["getProjectDriveSettings"],
  updateProjectDriveSettings: ((projectId: string, patch: { parentFolder?: string | null; subfolders?: string[] }) =>
    settingsCall(() => appClient().drive.updateSettings(projectId, patch))) as Drive["updateProjectDriveSettings"],
  createMilestoneFolder: ((projectId: string, milestoneId: string) =>
    folderCall(async () => {
      const r = await appClient().milestones.createDriveFolder(projectId, milestoneId);
      return { folder: folderOf(r.folder), existing: r.existing === true };
    })) as Drive["createMilestoneFolder"],
  setMilestoneFolder: ((projectId: string, milestoneId: string, folderLinkId: string) =>
    folderCall(async () => ({ folder: folderOf(await appClient().milestones.setDriveFolder(projectId, milestoneId, folderLinkId)) }))) as Drive["setMilestoneFolder"],
  unsetMilestoneFolder: ((projectId: string, milestoneId: string) =>
    folderCall(async () => {
      await appClient().milestones.unsetDriveFolder(projectId, milestoneId);
      return {};
    })) as Drive["unsetMilestoneFolder"],
};

// --- il service account dell'istanza ----------------------------------------------

/** La lettura del server: `configuredBy` col suo id e l'email (il server non dà il nome). */
const serviceAccountOf = (v: Any): GoogleServiceAccountView => ({
  configured: v.configured === true,
  email: v.email ?? null,
  configuredAt: v.configuredAt ?? null,
  configuredBy: v.configuredBy ? { id: v.configuredBy.id, label: v.configuredBy.email } : null,
});

/** I rifiuti delle scritture d'istanza: la riconferma, `invalid_key` e `token_failed` come `invalid` col motivo. */
function instanceRefusal(error: unknown): Extract<InstanceResult, { ok: false }> {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === "reauth_required") return { ok: false, error: "reauth_required" };
  if (error.code === "invalid_key" || error.code === "token_failed") return { ok: false, error: "invalid", reason: error.code };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 404) return { ok: false, error: "not_found" };
  return { ok: false, error: "invalid", reason: error.code || "failed" };
}

export const liveServiceAccount: Partial<Instance> = {
  getGoogleServiceAccount: (async () => serviceAccountOf(await appClient().googleServiceAccount.get())) as Instance["getGoogleServiceAccount"],
  setGoogleServiceAccount: (async (key: string) => {
    try {
      return { ok: true, serviceAccount: serviceAccountOf(await appClient().googleServiceAccount.set(key.trim())) };
    } catch (error) {
      return instanceRefusal(error);
    }
  }) as Instance["setGoogleServiceAccount"],
  removeGoogleServiceAccount: (async () => {
    try {
      await appClient().googleServiceAccount.remove();
      return { ok: true };
    } catch (error) {
      return instanceRefusal(error);
    }
  }) as Instance["removeGoogleServiceAccount"],
};
