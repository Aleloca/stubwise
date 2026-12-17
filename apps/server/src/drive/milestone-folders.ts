import { instanceSettings, projects, type Db } from "@stubwise/db";
import type { FetchImpl } from "@stubwise/google";
import { checkParentFolder, serviceAccountTokenFor, type DriveParentError } from "@stubwise/notifications";
import { checkSubfolderTemplate, driveFolderUrl, parseDriveFolderLink, type ProjectDriveSettings } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import { recordChange, type ChangeInput } from "../services/change-log.js";
import { projectObject } from "../services/project-settings-log.js";
import { DriveError } from "./service.js";

/**
 * Sviluppo prodotti, fetta 5: la madre e il modello del Drive di un progetto
 * (D2, D8), e le cartelle dei traguardi (D3, D10). Le cartelle le crea il
 * service account dell'istanza (`@stubwise/notifications`,
 * `drive-folder-create.ts`), mai la casella di una persona.
 */
export interface MilestoneFolderDeps {
  db: Db;
  encryptionKey: Buffer;
  fetchImpl?: FetchImpl;
}

type Actor = ChangeInput["actor"];

/** Lo status HTTP di un errore della madre o del service account (D9). */
export function parentErrorStatus(error: DriveParentError): number {
  return error === "token_failed" ? 502 : 409;
}

const PARENT_MESSAGES: Record<DriveParentError, string> = {
  service_account_missing: "The instance has no Google service account.",
  token_failed: "Google did not accept the instance service account.",
  parent_missing: "The parent folder does not exist any more.",
  parent_not_folder: "The link is not a folder.",
  parent_not_shared_drive: "The parent folder must be in a shared drive.",
  parent_unreachable: "The service account cannot add folders there: add it to the shared drive as Content manager.",
  parent_not_set: "The project has no Drive parent folder: set it in the project settings.",
};
export const parentError = (error: DriveParentError) => new DriveError(parentErrorStatus(error), error, PARENT_MESSAGES[error]);

/** Le impostazioni Drive del progetto, con il service account (l'email, mai la chiave). */
export async function getDriveSettings(db: Db, projectId: string): Promise<ProjectDriveSettings> {
  const [p] = await db
    .select({ id: projects.driveParentFolderId, name: projects.driveParentFolderName, subfolders: projects.driveSubfolderTemplate })
    .from(projects)
    .where(eq(projects.id, projectId));
  const [sa] = await db.select({ email: instanceSettings.googleSaEmail }).from(instanceSettings).where(eq(instanceSettings.id, 1));
  return {
    parentFolder: p?.id ? { id: p.id, name: p.name ?? "", url: driveFolderUrl(p.id) } : null,
    subfolders: p?.subfolders ?? [],
    serviceAccount: { configured: !!sa?.email, email: sa?.email ?? null },
  };
}

/**
 * Cambia la madre e il modello (D2, D8, S3). Una madre nuova si verifica col
 * service account PRIMA di salvarla: deve stare in un Drive condiviso in cui
 * il service account può aggiungere cartelle.
 */
export async function updateDriveSettings(
  deps: MilestoneFolderDeps,
  actor: Actor,
  projectId: string,
  patch: { parentFolder?: string | null | undefined; subfolders?: string[] | undefined },
): Promise<ProjectDriveSettings> {
  const set: Partial<typeof projects.$inferInsert> = {};
  if (patch.subfolders !== undefined) {
    const t = checkSubfolderTemplate(patch.subfolders);
    if (!t.ok) throw new DriveError(400, "invalid_subfolders", `Subfolder ${t.index + 1}: ${t.error}`);
    set.driveSubfolderTemplate = t.names;
  }
  if (patch.parentFolder === null) {
    set.driveParentFolderId = null;
    set.driveParentFolderName = null;
  } else if (patch.parentFolder !== undefined) {
    const id = parseDriveFolderLink(patch.parentFolder);
    if (!id) throw new DriveError(400, "invalid_folder_link", "Paste the link of a Google Drive folder.");
    const token = await serviceAccountTokenFor(deps);
    if (!token.ok) throw parentError(token.error);
    const parent = await checkParentFolder(token.accessToken, id, deps);
    if (!parent.ok) throw parentError(parent.error);
    set.driveParentFolderId = id;
    set.driveParentFolderName = parent.name;
  }
  if (Object.keys(set).length > 0) {
    await deps.db.transaction(async (tx) => {
      const [p] = await tx.update(projects).set(set).where(eq(projects.id, projectId)).returning({ id: projects.id, code: projects.code });
      if (p) await recordChange(tx, { type: "project.drive_settings_changed", actor, projectId, data: { object: projectObject(p) } });
    });
  }
  return getDriveSettings(deps.db, projectId);
}
