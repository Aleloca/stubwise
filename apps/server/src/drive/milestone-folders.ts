import { randomUUID } from "node:crypto";
import { driveFolderLinks, instanceSettings, milestones, projects, type Db } from "@stubwise/db";
import type { FetchImpl } from "@stubwise/google";
import {
  checkParentFolder,
  createMilestoneFolder,
  serviceAccountTokenFor,
  type DriveCreateError,
  type DriveCreationVia,
  type DriveParentError,
  type RecordFolderCreated,
} from "@stubwise/notifications";
import { checkSubfolderTemplate, driveFolderUrl, parseDriveFolderLink, type MilestoneDriveFolder, type ProjectDriveSettings } from "@stubwise/shared";
import { and, eq, inArray, ne } from "drizzle-orm";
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
  const [current] = await deps.db
    .select({ parent: projects.driveParentFolderId, subfolders: projects.driveSubfolderTemplate })
    .from(projects)
    .where(eq(projects.id, projectId));
  const set: Partial<typeof projects.$inferInsert> = {};
  if (patch.subfolders !== undefined) {
    const t = checkSubfolderTemplate(patch.subfolders);
    if (!t.ok) throw new DriveError(400, "invalid_subfolders", `Subfolder ${t.index + 1}: ${t.error}`);
    // Uguale a prima: niente da scrivere (review della #228, 14).
    if (JSON.stringify(t.names) !== JSON.stringify(current?.subfolders ?? [])) set.driveSubfolderTemplate = t.names;
  }
  if (patch.parentFolder === null) {
    if (current?.parent) {
      set.driveParentFolderId = null;
      set.driveParentFolderName = null;
    }
  } else if (patch.parentFolder !== undefined) {
    const id = parseDriveFolderLink(patch.parentFolder);
    if (!id) throw new DriveError(400, "invalid_folder_link", "Paste the link of a Google Drive folder.");
    // La stessa madre di prima: non si riverifica e non si riscrive (review della #228, 14).
    if (id !== current?.parent) {
      await assertParentFree(deps.db, projectId, id);
      const token = await serviceAccountTokenFor(deps);
      if (!token.ok) throw parentError(token.error);
      const parent = await checkParentFolder(token.accessToken, id, deps);
      if (!parent.ok) throw parentError(parent.error);
      set.driveParentFolderId = id;
      set.driveParentFolderName = parent.name;
    }
  }
  if (Object.keys(set).length > 0) {
    try {
      await deps.db.transaction(async (tx) => {
        const [p] = await tx.update(projects).set(set).where(eq(projects.id, projectId)).returning({ id: projects.id, code: projects.code });
        if (p) await recordChange(tx, { type: "project.drive_settings_changed", actor, projectId, data: { object: projectObject(p) } });
      });
    } catch (error) {
      // Due PUT insieme sulla stessa madre: l'indice unico la dà a uno solo (review della #228).
      const e = error as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
      const c = e.cause ?? e;
      if (c.code === "23505" && c.constraint_name === "projects_drive_parent_folder_idx") throw PARENT_IN_USE();
      throw error;
    }
  }
  return getDriveSettings(deps.db, projectId);
}

/**
 * La madre non può essere una cartella già collegata a un QUALUNQUE progetto
 * (a mano o dal service account: i file finirebbero nel Drive, nella ricerca e
 * in Claude di quel progetto), né la madre di un altro progetto (review della
 * #228, 4, decisione dell'orchestratrice).
 */
const PARENT_IN_USE = () => new DriveError(409, "parent_in_use", "This folder is already used by a project: pick a folder no project links or uses as its parent.");

async function assertParentFree(db: Db, projectId: string, folderId: string): Promise<void> {
  const [linked] = await db.select({ id: driveFolderLinks.id }).from(driveFolderLinks).where(eq(driveFolderLinks.googleFolderId, folderId)).limit(1);
  const [otherParent] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.driveParentFolderId, folderId), ne(projects.id, projectId)))
    .limit(1);
  if (linked || otherParent) throw PARENT_IN_USE();
}

// --- Le cartelle dei traguardi (task 7) -----------------------------------

/** Le cartelle dei traguardi, per id del traguardo, in una query (derivate a lettura). */
export async function driveFoldersOfMilestones(db: Db, milestoneIds: string[]): Promise<Map<string, MilestoneDriveFolder>> {
  const out = new Map<string, MilestoneDriveFolder>();
  if (milestoneIds.length === 0) return out;
  const rows = await db
    .select({ milestoneId: driveFolderLinks.milestoneId, id: driveFolderLinks.id, name: driveFolderLinks.name, googleFolderId: driveFolderLinks.googleFolderId, via: driveFolderLinks.viaServiceAccount })
    .from(driveFolderLinks)
    .where(inArray(driveFolderLinks.milestoneId, milestoneIds));
  for (const r of rows) if (r.milestoneId) out.set(r.milestoneId, { linkId: r.id, name: r.name, url: driveFolderUrl(r.googleFolderId), viaServiceAccount: r.via });
  return out;
}

/**
 * Da dove arriva la richiesta (D12): una chiave API o un PAT a mano (l'MCP)
 * sono l'API; la sessione e le app (desktop, mobile) sono il bottone.
 */
export function viaOf(user: { apiKeyId?: string; patKind?: string }): DriveCreationVia {
  return user.apiKeyId !== undefined || user.patKind === "manual" ? "api" : "button";
}

const CREATE_STATUS: Record<DriveCreateError, number> = {
  service_account_missing: 409,
  token_failed: 502,
  parent_missing: 409,
  parent_not_folder: 409,
  parent_not_shared_drive: 409,
  parent_unreachable: 409,
  parent_not_set: 409,
  milestone_not_found: 404,
  milestone_has_folder: 409,
  creation_in_progress: 409,
  google_failed: 502,
};
const CREATE_MESSAGES: Partial<Record<DriveCreateError, string>> = {
  milestone_not_found: "Milestone not found",
  milestone_has_folder: "The milestone already has a folder.",
  creation_in_progress: "The folder of this milestone is being created.",
  google_failed: "Google did not create the folder: try again.",
};

/** Il registro della creazione (D12), dal server. */
export const recordFolderCreatedBy =
  (actor: Actor): RecordFolderCreated =>
  async (tx, e) => {
    await recordChange(tx, {
      type: "drive.folder_created",
      actor,
      projectId: e.projectId,
      data: { object: { type: "drive_folder", id: e.folder.linkId, label: e.folder.name }, params: { via: e.via, milestone: e.milestone.name } },
    });
  };

/** Crea la cartella del traguardo col service account (D3): il bottone e l'API. */
export async function createFolderForMilestone(
  deps: MilestoneFolderDeps,
  actor: Exclude<Actor, "system">,
  via: DriveCreationVia,
  projectId: string,
  milestoneId: string,
): Promise<{ folder: MilestoneDriveFolder; existing: boolean }> {
  const r = await createMilestoneFolder(deps, { projectId, milestoneId, requestedBy: actor.id, via, idempotencyKey: `${via}:${milestoneId}:${randomUUID()}`, record: recordFolderCreatedBy(actor) });
  if (!r.ok) {
    if (r.error in PARENT_MESSAGES) throw parentError(r.error as DriveParentError);
    throw new DriveError(CREATE_STATUS[r.error], r.error, CREATE_MESSAGES[r.error] ?? r.error);
  }
  return { folder: { linkId: r.folder.linkId, name: r.folder.name, url: r.folder.url, viaServiceAccount: r.folder.viaServiceAccount }, existing: r.existing };
}

/**
 * Lega una cartella già collegata al progetto a un traguardo (D10), anche
 * spostandola da un altro: una cartella per traguardo. Una cartella collegata
 * a mano resta letta con la casella di chi l'ha collegata (B3/B4).
 */
export async function setMilestoneFolder(db: Db, actor: Actor, projectId: string, milestoneId: string, folderLinkId: string): Promise<MilestoneDriveFolder> {
  return db.transaction(async (tx) => {
    const [m] = await tx.select({ id: milestones.id, name: milestones.name }).from(milestones).where(and(eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
    if (!m) throw new DriveError(404, "milestone_not_found", "Milestone not found");
    const [link] = await tx
      .select()
      .from(driveFolderLinks)
      .where(and(eq(driveFolderLinks.id, folderLinkId), eq(driveFolderLinks.projectId, projectId)))
      .for("update");
    if (!link) throw new DriveError(404, "not_found", "Not found");
    if (link.milestoneId === m.id) return toView(link);
    const [taken] = await tx.select({ id: driveFolderLinks.id }).from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, m.id));
    if (taken) throw new DriveError(409, "milestone_has_folder", "The milestone already has a folder.");
    const [after] = await tx.update(driveFolderLinks).set({ milestoneId: m.id }).where(eq(driveFolderLinks.id, link.id)).returning();
    await recordChange(tx, { type: "drive.folder_milestone_set", actor, projectId, data: { object: { type: "drive_folder", id: link.id, label: link.name }, params: { milestone: m.name } } });
    return toView(after!);
  });
}

/** Slega la cartella dal traguardo (D10): resta collegata al progetto, e su Google non cambia niente. */
export async function unsetMilestoneFolder(db: Db, actor: Actor, projectId: string, milestoneId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [m] = await tx.select({ id: milestones.id, name: milestones.name }).from(milestones).where(and(eq(milestones.id, milestoneId), eq(milestones.projectId, projectId)));
    if (!m) throw new DriveError(404, "milestone_not_found", "Milestone not found");
    const [link] = await tx.update(driveFolderLinks).set({ milestoneId: null }).where(eq(driveFolderLinks.milestoneId, m.id)).returning();
    if (link) await recordChange(tx, { type: "drive.folder_milestone_unset", actor, projectId, data: { object: { type: "drive_folder", id: link.id, label: link.name }, params: { milestone: m.name } } });
  });
}

const toView = (l: typeof driveFolderLinks.$inferSelect): MilestoneDriveFolder => ({ linkId: l.id, name: l.name, url: driveFolderUrl(l.googleFolderId), viaServiceAccount: l.viaServiceAccount });
