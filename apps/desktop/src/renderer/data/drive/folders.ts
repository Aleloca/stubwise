import { DRIVE_FOLDER_FILES_MAX, DRIVE_FOLDER_MAX_DEPTH } from "@stubwise/shared";
import { personMasker } from "../access/hidden";
import { copy, gate, newId, now, state } from "../store";
import type {
  DriveFile,
  DriveFolder,
  DriveFolderContents,
  DriveFolderPermissions,
  DriveFolderView,
  DriveMoveResult,
} from "../types";
import { can, viewerFor, type Permission } from "../viewer";
import { displayFileName, uniqueNameIn } from "./content";
import {
  driveFolderById,
  driveFolderChain,
  driveFolderDepth,
  driveFolderHeight,
  driveFolderSubtree,
} from "./folderTree";
import { driveRow } from "./reads";
import { canSeeDriveFile, canSeeDriveProject, driveFileFor } from "./visibility";
import { takenNames } from "./writes";

// Le cartelle native del Drive (fetta 1 di clienti e cartelle del Drive,
// 4 dic 2026; piano `docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-1-cartelle.md`).
// Le stesse regole del server (`apps/server/src/drive/folders.ts`):
// - crearne una, caricarci, spostarci un file: `drive.upload`;
// - rinominare, spostare, eliminare una cartella: `drive.upload` se è PROPRIA
//   e il suo albero non contiene elementi altrui, altrimenti `drive.manage`;
// - spostare un file: il proprio con `drive.upload`, l'altrui con `drive.manage`;
// - una cartella non vuota non si elimina (`folder_not_empty`), un ciclo è
//   `invalid_move`, un nome già fra le sorelle (senza maiuscole) `name_taken`;
// - una cartella di un altro progetto, o eliminata, è `not_found`.
// Nel prototipo un'eliminata se ne va dallo stato (il server tiene la lapide).

const forbidden = () => new Error("forbidden");
const notFound = () => new Error("not_found");
const invalid = (what: string) => new Error(`invalid: ${what}`);

const MAX_NAME = 255;

function need(me: string, perm: Permission, projectId: string): void {
  if (!can(viewerFor(me), perm, projectId)) throw forbidden();
}

function projectFor(me: string, projectId: string): void {
  if (!state.projectsById.has(projectId) || !canSeeDriveProject(me, projectId)) throw notFound();
}

/** Una cartella che chi agisce vede (il suo progetto lo vede), o `not_found`. */
function folderFor(me: string, id: string): DriveFolder {
  const folder = driveFolderById(id);
  if (!folder || !canSeeDriveProject(me, folder.projectId)) throw notFound();
  return folder;
}

/** Una cartella del progetto come destinazione (null = la radice), o `not_found`. */
function targetIn(projectId: string, id: string | null): void {
  if (id !== null && driveFolderById(id)?.projectId !== projectId) throw notFound();
}

/** Il nome ripulito come quello di un file (`displayFileName`, come il server), o `invalid: name`. */
function cleanName(name: string): string {
  // Vuoto lo rifiuta già lo schema del corpo (sul server, prima del servizio).
  if (name.trim().length === 0) throw invalid("name");
  const clean = displayFileName(name).trim();
  if (clean.length === 0 || clean.length > MAX_NAME) throw invalid("name");
  return clean;
}

/** Un nome già fra le sorelle vive (senza maiuscole), esclusa la cartella stessa. */
function nameTaken(projectId: string, parentId: string | null, name: string, except?: string): boolean {
  const lower = name.toLowerCase();
  return state.driveFolders.some(
    (f) =>
      f.projectId === projectId &&
      f.parentId === parentId &&
      f.id !== except &&
      f.name.toLowerCase() === lower,
  );
}

/** L'albero di una cartella contiene qualcosa che non ha creato `me`? */
function hasForeign(me: string, folder: DriveFolder): boolean {
  const ids = driveFolderSubtree(folder.id);
  return (
    state.driveFolders.some((f) => ids.has(f.id) && f.createdById !== me) ||
    state.driveFiles.some((f) => f.driveFolderId !== null && ids.has(f.driveFolderId) && f.addedById !== me)
  );
}

/** Rinominare, spostare, eliminare una cartella: la stessa regola per i tre. */
function canChangeFolder(me: string, folder: DriveFolder): boolean {
  const viewer = viewerFor(me);
  if (can(viewer, "drive.manage", folder.projectId)) return true;
  return (
    can(viewer, "drive.upload", folder.projectId) &&
    folder.createdById === me &&
    !hasForeign(me, folder)
  );
}

/** I permessi di una cartella per chi guarda (esportata per i test). */
export function driveFolderPermissions(me: string, folder: DriveFolder): DriveFolderPermissions {
  const ok = canChangeFolder(me, folder);
  return { rename: ok, move: ok, delete: ok };
}

function viewOf(me: string, folder: DriveFolder, mask = personMasker(me)): DriveFolderView {
  const view = copy(folder);
  return {
    ...view,
    createdById: view.createdById === null ? null : mask(view.createdById),
    permissions: driveFolderPermissions(me, folder),
  };
}

/** Per nome come il server: `lower(name)` con collation C (per codice, non per lingua), poi l'id. */
const byName = (a: { id: string; name: string }, b: { id: string; name: string }) => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

// --- leggere -------------------------------------------------------------------

/** Il contenuto di una cartella (null = la radice): percorso, sottocartelle e caricati. */
export async function listDriveFolderContents(
  projectId: string,
  folderId: string | null,
): Promise<DriveFolderContents> {
  const me = await gate("drive.listDriveFolderContents");
  projectFor(me, projectId);
  const folder = folderId === null ? null : folderFor(me, folderId);
  if (folder && folder.projectId !== projectId) throw notFound();
  const mask = personMasker(me);
  const files = state.driveFiles
    .filter(
      (f) =>
        f.projectId === projectId &&
        f.source === "upload" &&
        f.driveFolderId === folderId &&
        canSeeDriveFile(me, f),
    )
    .sort(byName);
  return {
    folder: folder ? viewOf(me, folder, mask) : null,
    path: driveFolderChain(folderId).map((f) => ({ id: f.id, name: f.name })),
    folders: state.driveFolders
      .filter((f) => f.projectId === projectId && f.parentId === folderId)
      .map((f) => viewOf(me, f, mask))
      .sort(byName),
    // Solo i caricati (i Google stanno nei loro gruppi alla radice), al più
    // `DRIVE_FOLDER_FILES_MAX` per nome, come il server.
    files: files.slice(0, DRIVE_FOLDER_FILES_MAX).map((f) => driveRow(me, f, mask)),
    truncated: files.length > DRIVE_FOLDER_FILES_MAX,
  };
}

/** Tutto l'albero vivo del progetto (il selettore di «Sposta»). */
export async function listDriveFolders(projectId: string): Promise<{ items: DriveFolderView[] }> {
  const me = await gate("drive.listDriveFolders");
  projectFor(me, projectId);
  const mask = personMasker(me);
  return {
    items: state.driveFolders
      .filter((f) => f.projectId === projectId)
      .map((f) => viewOf(me, f, mask))
      .sort(byName),
  };
}

// --- scrivere ------------------------------------------------------------------

/** Crea una cartella (`drive.upload`); `parentId` null = alla radice. */
export async function createDriveFolder(
  projectId: string,
  input: { parentId: string | null; name: string },
): Promise<DriveFolderView> {
  const me = await gate("drive.createDriveFolder");
  projectFor(me, projectId);
  // L'ordine del server: il permesso, il nome, poi il padre.
  need(me, "drive.upload", projectId);
  const name = cleanName(input.name);
  targetIn(projectId, input.parentId);
  // Oltre il livello 32 no (una cartella alla radice è al livello 1).
  if (driveFolderDepth(input.parentId) + 1 > DRIVE_FOLDER_MAX_DEPTH) throw invalid("too_deep");
  if (nameTaken(projectId, input.parentId, name)) throw invalid("name_taken");
  const folder: DriveFolder = {
    id: newId("dfo"),
    projectId,
    parentId: input.parentId,
    name,
    clientId: null,
    createdById: me,
    createdAt: now(),
  };
  state.driveFolders.push(folder);
  return viewOf(me, folder);
}

/** Rinomina e/o sposta una cartella (`parentId` null = alla radice). */
export async function updateDriveFolder(
  id: string,
  patch: { name?: string; parentId?: string | null },
): Promise<DriveFolderView> {
  const me = await gate("drive.updateDriveFolder");
  const folder = folderFor(me, id);
  if (patch.name === undefined && patch.parentId === undefined) throw invalid("name");
  // L'ordine del server: il nome, il permesso, la destinazione, il ciclo.
  const name = patch.name === undefined ? folder.name : cleanName(patch.name);
  if (!canChangeFolder(me, folder)) throw forbidden();
  const parentId = patch.parentId === undefined ? folder.parentId : patch.parentId;
  targetIn(folder.projectId, parentId);
  // Un ciclo: dentro sé stessa o una sua discendente.
  if (parentId !== null && driveFolderSubtree(folder.id).has(parentId)) throw invalid("invalid_move");
  // Spostando: la profondità del nuovo padre più l'altezza del sottoalbero, come il server.
  if (
    parentId !== folder.parentId &&
    driveFolderDepth(parentId) + driveFolderHeight(folder.id) > DRIVE_FOLDER_MAX_DEPTH
  )
    throw invalid("too_deep");
  if (nameTaken(folder.projectId, parentId, name, folder.id)) throw invalid("name_taken");
  folder.name = name;
  folder.parentId = parentId;
  return viewOf(me, folder);
}

/** Elimina una cartella VUOTA (niente eliminazioni ricorsive). */
export async function deleteDriveFolder(id: string): Promise<void> {
  const me = await gate("drive.deleteDriveFolder");
  const folder = folderFor(me, id);
  if (!canChangeFolder(me, folder)) throw forbidden();
  const notEmpty =
    state.driveFolders.some((f) => f.parentId === folder.id) ||
    state.driveFiles.some((f) => f.driveFolderId === folder.id);
  if (notEmpty) throw invalid("folder_not_empty");
  state.driveFolders = state.driveFolders.filter((f) => f.id !== folder.id);
}

/**
 * Sposta un caricato in una cartella del suo progetto (null = la radice). Se
 * nella destinazione il nome c'è già prende «(2)», e `keptBoth` lo dice.
 */
export async function moveDriveFile(id: string, folderId: string | null): Promise<DriveMoveResult> {
  const me = await gate("drive.moveDriveFile");
  const file: DriveFile | undefined = driveFileFor(me, id);
  if (!file) throw notFound();
  // L'ordine del server: un Google non va in una cartella, poi il permesso, poi la destinazione.
  if (file.source !== "upload") throw invalid("invalid_move");
  const viewer = viewerFor(me);
  const allowed =
    can(viewer, "drive.manage", file.projectId) ||
    (file.addedById === me && can(viewer, "drive.upload", file.projectId));
  if (!allowed) throw forbidden();
  targetIn(file.projectId, folderId);
  if (file.driveFolderId === folderId) return { file: driveRow(me, file), keptBoth: false };
  const name = uniqueNameIn(file.name, takenNames(file.projectId, folderId, file.id));
  const keptBoth = name !== file.name;
  file.driveFolderId = folderId;
  file.name = name;
  return { file: driveRow(me, file), keptBoth };
}
