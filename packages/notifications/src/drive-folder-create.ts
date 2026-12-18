import { changeLog, driveFolderCreations, driveFolderLinks, milestones, projects, users, type Db } from "@stubwise/db";
import { createDriveFolder, findFoldersByAppProperty, GoogleApiError, getFolderForCreation, listSubfolders, type FetchImpl } from "@stubwise/google";
import { CHANGE_DATA_SCHEMAS, driveFolderUrl } from "@stubwise/shared";
import { and, eq, sql } from "drizzle-orm";
import { serviceAccountAccessToken } from "./google-service-account.js";

/**
 * Sviluppo prodotti, fetta 5: la cartella Google di un traguardo, creata dal
 * service account dell'istanza dentro la madre del progetto. Un posto solo per
 * server (bottone, API) e worker (il passo d'automazione).
 */
export interface DriveCreateDeps {
  db: Db;
  encryptionKey: Buffer;
  /** Il `fetch` verso Google (i test lo sostituiscono). */
  fetchImpl?: FetchImpl;
}

/**
 * Perché una creazione o una madre non vanno (D9), in un codice che i client
 * traducono; mai la risposta grezza di Google.
 */
export type DriveParentError =
  | "service_account_missing"
  | "token_failed"
  | "parent_missing"
  | "parent_not_folder"
  | "parent_not_shared_drive"
  | "parent_unreachable"
  | "parent_not_set";

export const googleOptions = (deps: Pick<DriveCreateDeps, "fetchImpl">) => (deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});

/**
 * La madre vista dal service account (D2/D9): esiste, non è nel cestino, è una
 * cartella, sta in un Drive condiviso e il service account ci può aggiungere
 * figli. Un 404 o un 403 di Google sono «non raggiungibile» per il service
 * account (non è membro, o la cartella non c'è più).
 */
export async function checkParentFolder(
  accessToken: string,
  folderId: string,
  deps: Pick<DriveCreateDeps, "fetchImpl">,
): Promise<{ ok: true; name: string } | { ok: false; error: DriveParentError }> {
  try {
    const f = await getFolderForCreation({ accessToken, folderId }, googleOptions(deps));
    if (f.trashed) return { ok: false, error: "parent_missing" };
    if (!f.isFolder) return { ok: false, error: "parent_not_folder" };
    if (!f.driveId) return { ok: false, error: "parent_not_shared_drive" };
    if (!f.canAddChildren) return { ok: false, error: "parent_unreachable" };
    return { ok: true, name: f.name };
  } catch (error) {
    if (error instanceof GoogleApiError && (error.status === 404 || error.code === "file_not_found")) return { ok: false, error: "parent_missing" };
    if (error instanceof GoogleApiError && error.status >= 400 && error.status < 500) return { ok: false, error: "parent_unreachable" };
    throw error;
  }
}

/** Il token del service account, o l'errore di D9. */
export async function serviceAccountTokenFor(deps: DriveCreateDeps): Promise<{ ok: true; accessToken: string } | { ok: false; error: DriveParentError }> {
  const t = await serviceAccountAccessToken(deps.db, deps.encryptionKey, googleOptions(deps));
  return t.ok ? { ok: true, accessToken: t.accessToken } : { ok: false, error: t.error };
}

// --- La creazione (task 6) ---------------------------------------------------

/** Da dove viene la richiesta (D12). */
export type DriveCreationVia = "button" | "automation" | "api";

export type DriveCreateError =
  | DriveParentError
  | "milestone_not_found"
  | "milestone_has_folder"
  | "creation_in_progress"
  | "google_failed";

/** La cartella del traguardo, creata o già lì. */
export interface MilestoneFolder {
  linkId: string;
  googleFolderId: string;
  name: string;
  url: string;
}

/**
 * Chi scrive la voce del registro (D12): il server con `recordChange`, il
 * worker col suo scrittore. Gira DENTRO la transazione che collega la cartella.
 */
export type RecordFolderCreated = (
  tx: Db,
  entry: { projectId: string; folder: MilestoneFolder; milestone: { id: string; name: string }; via: DriveCreationVia },
) => Promise<void>;

/**
 * Le chiavi nelle `appProperties` della cartella (D11): il TRAGUARDO (con cui
 * la si ritrova, qualunque richiesta l'abbia creata: un'automazione fallita
 * dopo Google e poi il bottone non ne fanno due) e la riga di creazione.
 */
export const MILESTONE_PROPERTY = "stubwiseMilestone";
export const CREATION_PROPERTY = "stubwiseCreation";

/**
 * Crea la cartella di un traguardo dentro la madre del progetto, con le
 * sottocartelle del modello, e la collega al traguardo (D3, D10, D11).
 *
 * IDEMPOTENTE: la riga `pending` si scrive PRIMA di chiamare Google (una sola
 * per traguardo, e per `idempotencyKey`), e il traguardo va nelle
 * `appProperties` della cartella. Un tentativo rifatto (un worker morto fra
 * Google e la transazione, un effetto rieseguito, il bottone dopo
 * un'automazione fallita) ritrova la cartella per quella proprietà e completa
 * le sottocartelle che mancano: una cartella sola per traguardo.
 *
 * Un traguardo che ha già una cartella non ne crea un'altra: `existing` la
 * restituisce (S5: il passo d'automazione riesce ed espone quella).
 */
export async function createMilestoneFolder(
  deps: DriveCreateDeps,
  input: {
    projectId: string;
    milestoneId: string;
    requestedBy: string | null;
    via: DriveCreationVia;
    idempotencyKey: string;
    record: RecordFolderCreated;
  },
): Promise<{ ok: true; folder: MilestoneFolder; existing: boolean } | { ok: false; error: DriveCreateError }> {
  const { db } = deps;
  const [m] = await db
    .select({ id: milestones.id, name: milestones.name })
    .from(milestones)
    .where(and(eq(milestones.id, input.milestoneId), eq(milestones.projectId, input.projectId)));
  if (!m) return { ok: false, error: "milestone_not_found" };
  const linked = await folderOfMilestone(db, m.id);
  if (linked) return { ok: true, folder: linked, existing: true };

  const [p] = await db
    .select({ parent: projects.driveParentFolderId, subfolders: projects.driveSubfolderTemplate })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!p?.parent) return { ok: false, error: "parent_not_set" };

  // La riga «in corso»: la stessa chiave la riprende (anche dopo un fallimento),
  // un'altra chiave sullo stesso traguardo trova l'indice parziale occupato.
  let creationId: string;
  try {
    const [row] = await db
      .insert(driveFolderCreations)
      .values({ projectId: input.projectId, milestoneId: m.id, requestedBy: input.requestedBy, via: input.via, idempotencyKey: input.idempotencyKey })
      .onConflictDoUpdate({ target: driveFolderCreations.idempotencyKey, set: { status: "pending", error: null, finishedAt: null } })
      .returning({ id: driveFolderCreations.id });
    creationId = row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "creation_in_progress" };
    throw error;
  }
  const fail = async (error: DriveCreateError) => {
    await db.update(driveFolderCreations).set({ status: "failed", error, finishedAt: new Date() }).where(eq(driveFolderCreations.id, creationId));
    return { ok: false as const, error };
  };

  const token = await serviceAccountTokenFor(deps);
  if (!token.ok) return fail(token.error);
  const parent = await checkParentFolder(token.accessToken, p.parent, deps);
  if (!parent.ok) return fail(parent.error);

  let googleFolderId: string;
  try {
    const at = token.accessToken;
    const opts = googleOptions(deps);
    const found = await findFoldersByAppProperty({ accessToken: at, parentId: p.parent, key: MILESTONE_PROPERTY, value: m.id }, opts);
    googleFolderId =
      found[0]?.id ??
      (await createDriveFolder({ accessToken: at, name: m.name, parentId: p.parent, appProperties: { [MILESTONE_PROPERTY]: m.id, [CREATION_PROPERTY]: creationId } }, opts)).id;
    await db.update(driveFolderCreations).set({ googleFolderId }).where(eq(driveFolderCreations.id, creationId));
    if (p.subfolders.length > 0) {
      const have = new Set((await listSubfolders({ accessToken: at, parentId: googleFolderId }, opts)).map((s) => s.name.toLocaleLowerCase()));
      for (const name of p.subfolders) if (!have.has(name.toLocaleLowerCase())) await createDriveFolder({ accessToken: at, name, parentId: googleFolderId }, opts);
    }
  } catch (error) {
    if (error instanceof GoogleApiError) return fail("google_failed");
    throw error;
  }

  try {
    const folder = await db.transaction(async (tx) => {
      const [link] = await tx
        .insert(driveFolderLinks)
        .values({ projectId: input.projectId, googleFolderId, name: m.name, milestoneId: m.id, viaServiceAccount: true, linkedBy: input.requestedBy, syncRequestedAt: new Date() })
        .returning({ id: driveFolderLinks.id });
      await tx.update(driveFolderCreations).set({ status: "done", folderLinkId: link!.id, finishedAt: new Date() }).where(eq(driveFolderCreations.id, creationId));
      const out: MilestoneFolder = { linkId: link!.id, googleFolderId, name: m.name, url: driveFolderUrl(googleFolderId) };
      await input.record(tx as unknown as Db, { projectId: input.projectId, folder: out, milestone: m, via: input.via });
      return out;
    });
    return { ok: true, folder, existing: false };
  } catch (error) {
    // Nel frattempo qualcuno ha legato un'altra cartella al traguardo: quella su
    // Google resta (Stubwise non cancella mai su Google), e la creazione fallisce.
    if (isUniqueViolation(error)) return fail("milestone_has_folder");
    throw error;
  }
}

/** La cartella legata al traguardo, se c'è. */
export async function folderOfMilestone(db: Db, milestoneId: string): Promise<MilestoneFolder | null> {
  const [l] = await db
    .select({ id: driveFolderLinks.id, googleFolderId: driveFolderLinks.googleFolderId, name: driveFolderLinks.name })
    .from(driveFolderLinks)
    .where(eq(driveFolderLinks.milestoneId, milestoneId));
  return l ? { linkId: l.id, googleFolderId: l.googleFolderId, name: l.name, url: driveFolderUrl(l.googleFolderId) } : null;
}

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/**
 * Il registro della creazione fatta da un'AUTOMAZIONE (D12), scritto dal
 * worker. Il registro ha uno scrittore solo, `recordChange` del server; questa
 * è l'unica eccezione, ristretta a `drive.folder_created` col suo schema e con
 * chi possiede l'automazione come autore (`via: automation`). Gira dentro la
 * transazione che collega la cartella.
 */
export const recordFolderCreatedByAutomation =
  (ownerId: string): RecordFolderCreated =>
  async (tx, e) => {
    const [owner] = await tx.select({ email: users.email }).from(users).where(eq(users.id, ownerId));
    const data = CHANGE_DATA_SCHEMAS["drive.folder_created"]!.parse({
      object: { type: "drive_folder", id: e.folder.linkId, label: e.folder.name },
      params: { via: e.via, milestone: e.milestone.name },
    });
    await tx.insert(changeLog).values({
      at: sql`clock_timestamp()`,
      actorUserId: ownerId,
      actorEmail: owner?.email ?? "system",
      actorKind: owner ? "user" : "system",
      type: "drive.folder_created",
      projectId: e.projectId,
      subjectKind: data.object.type,
      subjectId: data.object.id,
      data,
    });
  };
