import { checkSubfolderTemplate, driveFolderUrl, parseDriveFolderLink, type SubfolderTemplateError } from "@stubwise/shared";
import { recordChange } from "../changelog/index";
import { gate, newId, now, state } from "../store";
import type { FolderLink, Milestone, MilestoneDriveFolder, ProjectDriveSettingsRecord, ServiceAccountFolder } from "../types";
import { can, viewerFor } from "../viewer";
import { writer } from "../writer";
import { canSeeDriveProject } from "./visibility";

// Sviluppo prodotti, fetta 5 nel prototipo: la cartella madre e il modello
// delle sottocartelle del progetto (D2, D8, S3), e la cartella Google di un
// traguardo (D3, D10, D11). Le regole sono quelle del server
// (`apps/server/src/drive/milestone-folders.ts`):
// - leggere le impostazioni: chi vede il progetto; scriverle:
//   `project.settings.manage`; creare, legare, spostare, slegare: `drive.manage`;
// - la madre si incolla (un link o l'id) e si verifica col service account
//   dell'istanza PRIMA di salvarla: deve stare in un Drive condiviso in cui il
//   service account può aggiungere cartelle (D9);
// - una cartella per traguardo; slegare la lascia collegata al progetto, e su
//   Google non si tocca niente (S4);
// - il nome della cartella è il nome del traguardo, e rinominarlo poi non la
//   rinomina (S2); le sottocartelle sono quelle del modello, un livello solo.
// Le cartelle create così le legge il service account (S6): i loro file non
// dipendono dalla casella di nessuno.

/** Le impostazioni Drive di un progetto come le legge chi lo vede (mai la chiave). */
export interface ProjectDriveSettingsView {
  parentFolder: { id: string; name: string; url: string } | null;
  subfolders: string[];
  serviceAccount: { configured: boolean; email: string | null };
}

/** I codici della madre e del service account (D9), uguali a quelli del server. */
export type DriveParentErrorCode =
  | "service_account_missing"
  | "token_failed"
  | "parent_missing"
  | "parent_not_folder"
  | "parent_not_shared_drive"
  | "parent_unreachable";

export type DriveSettingsError =
  | "forbidden"
  | "not_found"
  | "invalid_folder_link"
  | "invalid_subfolders"
  /** La madre è una cartella già collegata a un progetto (qualunque), o la madre di un altro progetto. */
  | "parent_in_use"
  | "failed"
  | DriveParentErrorCode;

export type DriveSettingsResult =
  | { ok: true; settings: ProjectDriveSettingsView }
  | { ok: false; error: DriveSettingsError; subfolderError?: SubfolderTemplateError; index?: number };

export type MilestoneFolderError =
  | "forbidden"
  | "not_found"
  | "parent_not_set"
  | "milestone_has_folder"
  | "creation_in_progress"
  | "google_failed"
  | "failed"
  | DriveParentErrorCode;

export type MilestoneFolderResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: MilestoneFolderError };

/** Da dove parte una creazione (D12): il registro lo scrive. */
export type DriveCreationVia = "button" | "automation" | "api";

const settingsOf = (projectId: string): ProjectDriveSettingsRecord | undefined =>
  state.projectDriveSettings.find((s) => s.projectId === projectId);

function settingsView(projectId: string): ProjectDriveSettingsView {
  const s = settingsOf(projectId);
  const sa = state.serviceAccount;
  return {
    parentFolder: s?.parentFolderId ? { id: s.parentFolderId, name: s.parentFolderName ?? "", url: driveFolderUrl(s.parentFolderId) } : null,
    subfolders: [...(s?.subfolders ?? [])],
    serviceAccount: { configured: !!sa, email: sa?.email ?? null },
  };
}

const projectObject = (projectId: string) => {
  const p = state.projectsById.get(projectId)!;
  return { type: "project", id: p.id, label: p.code };
};

const folderObject = (link: FolderLink) => ({ type: "drive_folder", id: link.id, label: link.name });

/** Il progetto, se chi agisce lo vede (vivo): un progetto invisibile è `not_found` (R-G5). */
const seesProject = (me: string, projectId: string) =>
  state.projectsById.has(projectId) && !state.projectsById.get(projectId)!.archived && canSeeDriveProject(me, projectId);

/**
 * La madre come la vede il service account (D9): `service_account_missing`
 * senza service account, `parent_unreachable` se non ci arriva,
 * `parent_not_shared_drive` fuori da un Drive condiviso.
 */
function checkParent(googleFolderId: string): { ok: true; folder: ServiceAccountFolder } | { ok: false; error: DriveParentErrorCode } {
  if (!state.serviceAccount) return { ok: false, error: "service_account_missing" };
  const folder = state.serviceAccountFolders.find((f) => f.googleFolderId === googleFolderId);
  if (!folder) return { ok: false, error: "parent_unreachable" };
  if (!folder.sharedDrive) return { ok: false, error: "parent_not_shared_drive" };
  return { ok: true, folder };
}

/** La madre e il modello del progetto (chi lo vede). */
export async function getProjectDriveSettings(projectId: string): Promise<DriveSettingsResult> {
  const me = await gate("drive.getProjectDriveSettings");
  if (!seesProject(me, projectId)) return { ok: false, error: "not_found" };
  return { ok: true, settings: settingsView(projectId) };
}

/**
 * Cambia la madre (un link, un id, o null per toglierla) e il modello
 * (`project.settings.manage`). Il modello si controlla con la regola condivisa
 * (`checkSubfolderTemplate`); una madre nuova col service account, prima di
 * salvare. Niente cambiato, niente scritto.
 */
export async function updateProjectDriveSettings(
  projectId: string,
  patch: { parentFolder?: string | null; subfolders?: string[] },
): Promise<DriveSettingsResult> {
  const me = await writer("drive.updateProjectDriveSettings");
  if (!seesProject(me, projectId)) return { ok: false, error: "not_found" };
  if (!can(viewerFor(me), "project.settings.manage", projectId)) return { ok: false, error: "forbidden" };
  const current = settingsOf(projectId) ?? { projectId, parentFolderId: null, parentFolderName: null, subfolders: [] };
  const next = { ...current, subfolders: [...current.subfolders] };
  if (patch.subfolders !== undefined) {
    const t = checkSubfolderTemplate(patch.subfolders);
    if (!t.ok) return { ok: false, error: "invalid_subfolders", subfolderError: t.error, index: t.index };
    next.subfolders = t.names;
  }
  if (patch.parentFolder === null) {
    next.parentFolderId = null;
    next.parentFolderName = null;
  } else if (patch.parentFolder !== undefined) {
    const id = parseDriveFolderLink(patch.parentFolder);
    if (!id) return { ok: false, error: "invalid_folder_link" };
    // La stessa madre di prima non si riverifica (come il server): cambiare le
    // sottocartelle non dipende da Google.
    if (id !== current.parentFolderId) {
      // Una cartella collegata a un progetto, o la madre di un altro, non fa da madre.
      const inUse =
        state.folderLinks.some((l) => l.googleFolderId === id) ||
        state.projectDriveSettings.some((s) => s.projectId !== projectId && s.parentFolderId === id);
      if (inUse) return { ok: false, error: "parent_in_use" };
      const parent = checkParent(id);
      if (!parent.ok) return { ok: false, error: parent.error };
      next.parentFolderId = id;
      next.parentFolderName = parent.folder.name;
    }
  }
  const changed =
    next.parentFolderId !== current.parentFolderId ||
    next.subfolders.length !== current.subfolders.length ||
    next.subfolders.some((n, i) => n !== current.subfolders[i]);
  if (changed) {
    state.projectDriveSettings = [...state.projectDriveSettings.filter((s) => s.projectId !== projectId), next];
    recordChange({ kind: "project.drive_settings_changed", actorId: me, projectId, object: projectObject(projectId) });
  }
  return { ok: true, settings: settingsView(projectId) };
}

// --- la cartella del traguardo -------------------------------------------------------

/** La cartella di un traguardo, derivata dalla cartella collegata che lo nomina (D10). */
export function milestoneDriveFolderOf(milestoneId: string): MilestoneDriveFolder | null {
  const link = state.folderLinks.find((l) => l.milestoneId === milestoneId);
  return link
    ? { linkId: link.id, name: link.name, url: driveFolderUrl(link.googleFolderId), viaServiceAccount: link.viaServiceAccount === true }
    : null;
}

/** Il traguardo del progetto che chi agisce vede, o il rifiuto (`not_found` per un traguardo d'altri, R-G5). */
function milestoneFor(me: string, projectId: string, milestoneId: string): { milestone: Milestone } | { refusal: MilestoneFolderResult } {
  if (!seesProject(me, projectId)) return { refusal: { ok: false, error: "not_found" } };
  const milestone = state.milestones.find((m) => m.id === milestoneId && m.projectId === projectId);
  if (!milestone) return { refusal: { ok: false, error: "not_found" } };
  if (!can(viewerFor(me), "drive.manage", projectId)) return { refusal: { ok: false, error: "forbidden" } };
  return { milestone };
}

/**
 * Crea la cartella del traguardo col service account, a nome di `me` (già
 * passato dal cancello): il bottone, e il passo delle automazioni del
 * prototipo. In ordine: il traguardo, la sua cartella (una sola), la madre
 * (D9), poi la cartella col nome del traguardo e le sottocartelle del modello,
 * il legame e la voce del registro (D12). Su Google, nel prototipo, è una
 * cartella in più fra quelle che il service account raggiunge.
 */
export function createMilestoneFolderAs(
  me: string,
  projectId: string,
  milestoneId: string,
  via: DriveCreationVia,
): MilestoneFolderResult<{ folder: MilestoneDriveFolder; existing: boolean }> {
  // Come il server: un traguardo che ha già la cartella risponde con quella
  // (`existing: true`, la sua `viaServiceAccount` vera), senza crearne un'altra.
  const found = milestoneFor(me, projectId, milestoneId);
  if ("refusal" in found) return found.refusal as MilestoneFolderResult<never>;
  const existing = milestoneDriveFolderOf(found.milestone.id);
  if (existing) return { ok: true, folder: existing, existing: true };
  const planned = planMilestoneFolderAs(me, projectId, milestoneId);
  if (!planned.ok) return planned;
  const { milestone, settings } = planned;
  const googleFolderId = newId("gfolder-sa");
  state.serviceAccountFolders.push({ googleFolderId, name: milestone.name, sharedDrive: true, parentId: settings.parentFolderId });
  for (const name of settings.subfolders)
    state.serviceAccountFolders.push({ googleFolderId: newId("gfolder-sa"), name, sharedDrive: true, parentId: googleFolderId });
  const link: FolderLink = {
    id: newId("fl"),
    projectId,
    name: milestone.name,
    googleFolderId,
    linkedById: me,
    linkedAt: now(),
    status: "ok",
    expiredAt: null,
    lastSyncedAt: now(),
    milestoneId: milestone.id,
    viaServiceAccount: true,
  };
  state.folderLinks.push(link);
  recordChange({ kind: "drive.folder_created", actorId: me, projectId, object: folderObject(link), params: { via, milestone: milestone.name } });
  return { ok: true, folder: milestoneDriveFolderOf(milestone.id)!, existing: false };
}

/**
 * I controlli della creazione, senza scrivere (la creazione vera e la prova
 * delle automazioni): il traguardo, la sua cartella (una sola), la madre (D9).
 */
export function planMilestoneFolderAs(
  me: string,
  projectId: string,
  milestoneId: string,
): MilestoneFolderResult<{ milestone: Milestone; settings: ProjectDriveSettingsRecord }> {
  const found = milestoneFor(me, projectId, milestoneId);
  if ("refusal" in found) return found.refusal as MilestoneFolderResult<never>;
  const { milestone } = found;
  if (milestoneDriveFolderOf(milestone.id)) return { ok: false, error: "milestone_has_folder" };
  const settings = settingsOf(projectId);
  if (!settings?.parentFolderId) return { ok: false, error: "parent_not_set" };
  const parent = checkParent(settings.parentFolderId);
  if (!parent.ok) return { ok: false, error: parent.error };
  return { ok: true, milestone, settings };
}

/** «Create Google folder» sul traguardo (D3, `drive.manage`). */
export async function createMilestoneFolder(
  projectId: string,
  milestoneId: string,
): Promise<MilestoneFolderResult<{ folder: MilestoneDriveFolder; existing: boolean }>> {
  const me = await writer("drive.createMilestoneFolder");
  return createMilestoneFolderAs(me, projectId, milestoneId, "button");
}

/**
 * Lega al traguardo una cartella già collegata al progetto, anche spostandola
 * da un altro traguardo (D10): una cartella per traguardo
 * (`milestone_has_folder` se il traguardo ne ha già un'altra).
 */
export async function setMilestoneFolder(
  projectId: string,
  milestoneId: string,
  folderLinkId: string,
): Promise<MilestoneFolderResult<{ folder: MilestoneDriveFolder }>> {
  const me = await writer("drive.setMilestoneFolder");
  const found = milestoneFor(me, projectId, milestoneId);
  if ("refusal" in found) return found.refusal as MilestoneFolderResult<never>;
  const { milestone } = found;
  const link = state.folderLinks.find((l) => l.id === folderLinkId && l.projectId === projectId);
  if (!link) return { ok: false, error: "not_found" };
  if (link.milestoneId !== milestone.id) {
    if (milestoneDriveFolderOf(milestone.id)) return { ok: false, error: "milestone_has_folder" };
    link.milestoneId = milestone.id;
    recordChange({ kind: "drive.folder_milestone_set", actorId: me, projectId, object: folderObject(link), params: { milestone: milestone.name } });
  }
  return { ok: true, folder: milestoneDriveFolderOf(milestone.id)! };
}

/** Slega la cartella dal traguardo: resta collegata al progetto (S4); niente su Google. */
export async function unsetMilestoneFolder(projectId: string, milestoneId: string): Promise<MilestoneFolderResult> {
  const me = await writer("drive.unsetMilestoneFolder");
  const found = milestoneFor(me, projectId, milestoneId);
  if ("refusal" in found) return found.refusal;
  const link = state.folderLinks.find((l) => l.milestoneId === found.milestone.id);
  if (link) {
    link.milestoneId = null;
    recordChange({ kind: "drive.folder_milestone_unset", actorId: me, projectId, object: folderObject(link), params: { milestone: found.milestone.name } });
  }
  return { ok: true };
}
