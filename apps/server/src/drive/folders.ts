import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { driveFiles, driveFolders, projects, type Db } from "@stubwise/db";
import { DRIVE_FOLDER_FILES_MAX, DRIVE_FOLDER_MAX_DEPTH, type DriveFileRow, type DriveFolder, type DriveFolderContents, type DriveFolderPath } from "@stubwise/shared";
import { projectPermissionsFor, visibleProjectIds, scopeIncludes } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import { displayFileName } from "../storage/filenames.js";
import { isUniqueViolation } from "../routes/shared.js";
import {
  assertFolderInProject,
  DriveError,
  drivePermsLookup,
  driveRowOf,
  freeDriveName,
  lockDrive,
  selectDriveRows,
  takenNames,
  visibleDriveFile,
  withDrivePaths,
} from "./service.js";

/**
 * Le cartelle NATIVE del Drive di un progetto (fetta 1 di clienti e cartelle
 * del Drive, 4 dic 2026; invariante `docs/invariants/drive.md`, «Le
 * cartelle»). Non sono le cartelle Google collegate (`drive/google.ts`).
 * - Chi vede: i membri del progetto, come il resto del Drive (404 agli altri).
 * - Creare una cartella, caricarci e spostarci un PROPRIO file: `drive.upload`.
 *   Rinominare, spostare, eliminare una cartella: `drive.upload` se è PROPRIA e
 *   il suo albero vivo non contiene elementi altrui, altrimenti `drive.manage`.
 *   Spostare un file altrui: `drive.manage`. I permessi delle righe seguono la
 *   STESSA regola (`folderPermissions`, `toRow` per `move` del file).
 * - Una cartella di un altro progetto, eliminata o inesistente come
 *   destinazione: 404, e niente scritto.
 * - Eliminare lascia la lapide, e solo una cartella VUOTA (409
 *   `folder_not_empty`): niente eliminazioni ricorsive.
 * - OGNI scrittura prende il lock del Drive del progetto (`lockDrive`), lo
 *   stesso dei caricamenti: due spostamenti incrociati non fanno un ciclo,
 *   perché il secondo vede il primo e risponde 400 `invalid_move`.
 */

type Viewer = Pick<SessionUser, "id" | "instancePermissions">;
type FolderRow = typeof driveFolders.$inferSelect;
type Perms = ReadonlySet<string>;

const NAME_MAX = 255;
const notFound = () => new DriveError(404, "not_found", "Not found");
const forbidden = (message: string) => new DriveError(403, "forbidden", message);

/** I permessi nel progetto, o 404 se chi chiama non lo vede (o il progetto non c'è). */
async function projectAccess(db: Db, viewer: Viewer, projectId: string): Promise<Perms> {
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
  if (!project || !scopeIncludes(await visibleProjectIds(db, viewer), projectId)) throw notFound();
  return (await projectPermissionsFor(db, viewer, projectId)) ?? new Set();
}

/**
 * Il nome di una cartella ripulito come quello di un file, 1–255 caratteri.
 * Lo usa anche la cartella di un cliente (review della #193): stessa regola di
 * una cartella fatta a mano.
 */
export function folderName(raw: string): string {
  const name = displayFileName(raw).trim();
  if (name.length === 0 || name.length > NAME_MAX) throw new DriveError(400, "invalid_name", `Folder names are 1 to ${NAME_MAX} characters`);
  return name;
}

/** Una cartella viva (con il suo progetto), o null. */
async function liveFolder(db: Pick<Db, "select">, id: string): Promise<FolderRow | null> {
  const [f] = await db.select().from(driveFolders).where(and(eq(driveFolders.id, id), isNull(driveFolders.deletedAt)));
  return f ?? null;
}

/** La cartella viva che chi chiama vede, coi suoi permessi nel progetto; 404 altrimenti. */
async function visibleFolder(db: Db, viewer: Viewer, id: string): Promise<{ folder: FolderRow; perms: Perms }> {
  const folder = await liveFolder(db, id);
  if (!folder) throw notFound();
  return { folder, perms: await projectAccess(db, viewer, folder.projectId) };
}

/**
 * Il sottoalbero VIVO di una cartella, lei compresa (CTE ricorsiva), con
 * l'altezza (1 = solo lei). SENZA tetto di profondità (review della fetta 1:
 * un tetto a 100 lasciava passare un ciclo su una catena più lunga), ma con
 * l'array del percorso: un ciclo già nei dati si ferma, non gira all'infinito.
 */
/**
 * La CTE del sottoalbero, riusabile come sottoquery. Il join scende anche sul
 * PROGETTO (review della fetta 1): così usa l'indice parziale
 * `(project_id, parent_id)` invece di scorrere le cartelle di tutti i progetti.
 */
function subtreeCte(folderId: string, select: SQL): SQL {
  return sql`
    with recursive sub(id, project_id, depth, seen) as (
      select f.id, f.project_id, 1, array[f.id] from drive_folders f where f.id = ${folderId} and f.deleted_at is null
      union all
      select c.id, c.project_id, sub.depth + 1, sub.seen || c.id from drive_folders c
        join sub on c.parent_id = sub.id and c.project_id = sub.project_id
       where c.deleted_at is null and not c.id = any(sub.seen)
    )
    ${select}`;
}

async function subtreeOf(tx: Pick<Db, "execute">, folderId: string): Promise<{ ids: string[]; height: number }> {
  const rows = (await tx.execute(subtreeCte(folderId, sql`select id, depth from sub`))) as unknown as { id: string; depth: number }[];
  const list = [...rows];
  return { ids: [...new Set(list.map((r) => r.id))], height: list.reduce((h, r) => Math.max(h, Number(r.depth)), 0) };
}

/** Gli id del sottoalbero VIVO di una cartella, lei compresa. */
export async function folderSubtreeIds(tx: Pick<Db, "execute">, folderId: string): Promise<string[]> {
  return (await subtreeOf(tx, folderId)).ids;
}

/**
 * Le briciole: dalla radice alla cartella, lei compresa. La salita si ferma a
 * un ciclo e al tetto di profondità: la sua lunghezza è la PROFONDITÀ della
 * cartella (1 = alla radice).
 */
export async function folderPath(tx: Pick<Db, "execute">, folderId: string): Promise<DriveFolderPath> {
  const rows = (await tx.execute(sql`
    with recursive up(id, parent_id, name, depth, seen) as (
      select f.id, f.parent_id, f.name, 0, array[f.id] from drive_folders f where f.id = ${folderId}
      union all
      select p.id, p.parent_id, p.name, up.depth + 1, up.seen || p.id from drive_folders p join up on p.id = up.parent_id
       where up.depth + 1 < ${DRIVE_FOLDER_MAX_DEPTH + 1} and not p.id = any(up.seen)
    )
    select id, name from up order by depth desc
  `)) as unknown as { id: string; name: string }[];
  return [...rows].map((r) => ({ id: r.id, name: r.name }));
}

const tooDeep = () => new DriveError(400, "too_deep", `Folders go at most ${DRIVE_FOLDER_MAX_DEPTH} levels deep`);

/**
 * Per ogni cartella VIVA del progetto: c'è qualcosa di altrui nel suo albero
 * (lei compresa)? Una cartella o un file vivi creati da un altro (o da un
 * utente eliminato: autore null). Due query per tutto il progetto, poi in
 * memoria dal basso: le cartelle di un progetto sono poche.
 */
async function foreignByFolder(db: Db, projectId: string, viewerId: string, folders: readonly FolderRow[]): Promise<Map<string, boolean>> {
  const filesForeign = await db
    .select({ folderId: driveFiles.folderId, foreign: sql<boolean>`bool_or(${driveFiles.addedBy} is distinct from ${viewerId})` })
    .from(driveFiles)
    .where(and(eq(driveFiles.projectId, projectId), isNull(driveFiles.deletedAt), sql`${driveFiles.folderId} is not null`))
    .groupBy(driveFiles.folderId);
  const own = new Map<string, boolean>(folders.map((f) => [f.id, f.createdBy !== viewerId]));
  for (const r of filesForeign) if (r.folderId && r.foreign && own.has(r.folderId)) own.set(r.folderId, true);
  const children = new Map<string, string[]>();
  for (const f of folders) if (f.parentId) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id]);
  // Senza tetto di profondità (review della fetta 1: i permessi letti devono
  // coincidere con la scrittura, che guarda tutto l'albero), e senza ricorsione
  // (una catena lunga non riempie lo stack): dal basso, in ordine inverso di
  // visita. Un ciclo già nei dati si ferma su `seen`.
  const memo = new Map<string, boolean>();
  for (const root of folders) {
    if (memo.has(root.id)) continue;
    const order: string[] = [];
    const seen = new Set<string>();
    const stack = [root.id];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id) || memo.has(id)) continue;
      seen.add(id);
      order.push(id);
      for (const c of children.get(id) ?? []) stack.push(c);
    }
    for (const id of order.reverse()) {
      let foreign = own.get(id) ?? false;
      if (!foreign) for (const c of children.get(id) ?? []) if (memo.get(c)) foreign = true;
      memo.set(id, foreign);
    }
  }
  return memo;
}

/** La regola dei permessi su una cartella: `drive.manage`, oppure `drive.upload` sulla propria senza elementi altrui. */
function mayChange(perms: Perms, folder: FolderRow, viewerId: string, foreign: boolean): boolean {
  if (perms.has("drive.manage")) return true;
  return perms.has("drive.upload") && folder.createdBy === viewerId && !foreign;
}

function toFolder(f: FolderRow, perms: Perms, viewerId: string, foreign: boolean): DriveFolder {
  const may = mayChange(perms, f, viewerId, foreign);
  return {
    id: f.id,
    projectId: f.projectId,
    parentId: f.parentId,
    name: f.name,
    clientId: f.clientId,
    createdById: f.createdBy,
    createdAt: f.createdAt.toISOString(),
    permissions: { rename: may, move: may, delete: may },
  };
}

async function liveProjectFolders(db: Pick<Db, "select">, projectId: string): Promise<FolderRow[]> {
  return db
    .select()
    .from(driveFolders)
    .where(and(eq(driveFolders.projectId, projectId), isNull(driveFolders.deletedAt)))
    .orderBy(asc(sql`lower(${driveFolders.name})`), asc(driveFolders.id));
}

/** Tutte le cartelle vive coi permessi di chi guarda (l'albero; e il calcolo per una pagina). */
async function foldersWithPerms(db: Db, viewer: Viewer, projectId: string, perms: Perms): Promise<DriveFolder[]> {
  const all = await liveProjectFolders(db, projectId);
  const foreign = await foreignByFolder(db, projectId, viewer.id, all);
  return all.map((f) => toFolder(f, perms, viewer.id, foreign.get(f.id) ?? false));
}

/** L'albero vivo di un progetto (il selettore di «Sposta»). */
export async function listDriveFolders(db: Db, viewer: Viewer, projectId: string): Promise<{ items: DriveFolder[] }> {
  const perms = await projectAccess(db, viewer, projectId);
  return { items: await foldersWithPerms(db, viewer, projectId, perms) };
}

/**
 * Il contenuto di una cartella (null = la radice): le sottocartelle vive, i
 * file CARICATI vivi e non nascosti che ci stanno, le briciole. I riferimenti
 * Google stanno fuori dall'albero (il nodo «Google Drive» del client).
 */
export async function listDriveFolderContents(db: Db, viewer: Viewer, projectId: string, folderId: string | null): Promise<DriveFolderContents> {
  const perms = await projectAccess(db, viewer, projectId);
  if (folderId) await assertFolderInProject(db, projectId, folderId);
  const all = await foldersWithPerms(db, viewer, projectId, perms);
  const rows = await selectDriveRows(db)
    .where(
      and(
        eq(driveFiles.projectId, projectId),
        isNull(driveFiles.deletedAt),
        eq(driveFiles.source, "upload"),
        eq(driveFiles.hidden, false),
        folderId ? eq(driveFiles.folderId, folderId) : isNull(driveFiles.folderId),
      ),
    )
    .orderBy(asc(sql`lower(${driveFiles.name})`), asc(driveFiles.id))
    // Un tetto (review della fetta 1): uno in più per sapere se ce ne sono altri.
    .limit(DRIVE_FOLDER_FILES_MAX + 1);
  const truncated = rows.length > DRIVE_FOLDER_FILES_MAX;
  const permsOf = await drivePermsLookup(db, viewer);
  const files: DriveFileRow[] = await withDrivePaths(
    db,
    rows.slice(0, DRIVE_FOLDER_FILES_MAX).map((r) => driveRowOf(r, viewer, permsOf)),
  );
  return {
    folder: folderId ? (all.find((f) => f.id === folderId) ?? null) : null,
    path: folderId ? await folderPath(db, folderId) : [],
    folders: all.filter((f) => f.parentId === folderId),
    files,
    truncated,
  };
}

/** Il nome è già di una sorella viva (senza maiuscole)? */
async function siblingTaken(tx: Pick<Db, "select">, projectId: string, parentId: string | null, name: string, exceptId?: string): Promise<boolean> {
  const [hit] = await tx
    .select({ id: driveFolders.id })
    .from(driveFolders)
    .where(
      and(
        eq(driveFolders.projectId, projectId),
        isNull(driveFolders.deletedAt),
        parentId ? eq(driveFolders.parentId, parentId) : isNull(driveFolders.parentId),
        sql`lower(${driveFolders.name}) = lower(${name})`,
        exceptId ? sql`${driveFolders.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(hit);
}
const nameTaken = () => new DriveError(409, "name_taken", "A folder with this name already exists here");

/** La cartella con i permessi di chi l'ha appena scritta (la risposta di create e update). */
async function folderView(db: Db, viewer: Viewer, id: string, perms: Perms): Promise<DriveFolder> {
  const folder = (await liveFolder(db, id))!;
  const all = await liveProjectFolders(db, folder.projectId);
  const foreign = await foreignByFolder(db, folder.projectId, viewer.id, all);
  return toFolder(folder, perms, viewer.id, foreign.get(id) ?? false);
}

/**
 * Crea una cartella (`drive.upload`). La fetta 2 (la cartella di un cliente,
 * nella transazione che crea il cliente) usa `insertDriveFolderTx`, con lo
 * stesso lock e le stesse regole.
 */
export async function createDriveFolder(
  db: Db,
  viewer: Viewer,
  projectId: string,
  input: { parentId: string | null; name: string },
): Promise<DriveFolder> {
  const perms = await projectAccess(db, viewer, projectId);
  if (!perms.has("drive.upload")) throw forbidden("You can't create folders in this project's Drive");
  const name = folderName(input.name);
  const id = await db.transaction(async (tx) => insertDriveFolderTx(tx, projectId, { parentId: input.parentId, name, createdBy: viewer.id }));
  return folderView(db, viewer, id, perms);
}

/**
 * L'insert di una cartella dentro una transazione: lock del Drive, padre vivo
 * dello stesso progetto (404), nome libero fra le sorelle (409). Chi chiama ha
 * GIÀ controllato i permessi (la rotta, o la fetta 2 per la cartella di un
 * cliente).
 */
export async function insertDriveFolderTx(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  projectId: string,
  input: { parentId: string | null; name: string; createdBy: string | null; clientId?: string | null },
): Promise<string> {
  await lockDrive(tx, projectId);
  if (input.parentId) {
    await assertFolderInProject(tx, projectId, input.parentId);
    // Il tetto di profondità: la nuova sta un livello sotto il padre.
    if ((await folderPath(tx, input.parentId)).length + 1 > DRIVE_FOLDER_MAX_DEPTH) throw tooDeep();
  }
  if (await siblingTaken(tx, projectId, input.parentId, input.name)) throw nameTaken();
  try {
    const [row] = await tx
      .insert(driveFolders)
      .values({ projectId, parentId: input.parentId, name: input.name, createdBy: input.createdBy, clientId: input.clientId ?? null })
      .returning({ id: driveFolders.id });
    return row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

/** Il controllo del permesso su una cartella esistente, sul suo albero di ADESSO (sotto il lock). */
async function assertMayChange(tx: Db | Parameters<Parameters<Db["transaction"]>[0]>[0], folder: FolderRow, perms: Perms, viewerId: string): Promise<void> {
  if (perms.has("drive.manage")) return;
  if (!perms.has("drive.upload") || folder.createdBy !== viewerId) throw forbidden("You can't change this folder");
  // Il sottoalbero come sottoquery (review della fetta 1), non come elenco di parametri.
  const subtree = subtreeCte(folder.id, sql`select id from sub`);
  const [foreignFolder] = await tx
    .select({ id: driveFolders.id })
    .from(driveFolders)
    .where(and(sql`${driveFolders.id} in (${subtree})`, sql`${driveFolders.createdBy} is distinct from ${viewerId}`))
    .limit(1);
  const [foreignFile] = await tx
    .select({ id: driveFiles.id })
    .from(driveFiles)
    .where(
      and(
        isNull(driveFiles.deletedAt),
        sql`${driveFiles.folderId} in (${subtree})`,
        sql`${driveFiles.addedBy} is distinct from ${viewerId}`,
      ),
    )
    .limit(1);
  if (foreignFolder || foreignFile) throw forbidden("This folder contains someone else's items");
}

/** Rinomina e/o sposta una cartella. Spostarla dentro sé stessa o una discendente: 400 `invalid_move`. */
export async function updateDriveFolder(db: Db, viewer: Viewer, id: string, patch: { name?: string | undefined; parentId?: string | null | undefined }): Promise<DriveFolder> {
  const { folder: seen, perms } = await visibleFolder(db, viewer, id);
  const name = patch.name !== undefined ? folderName(patch.name) : undefined;
  await db.transaction(async (tx) => {
    await lockDrive(tx, seen.projectId);
    const folder = await liveFolder(tx, id);
    if (!folder) throw notFound();
    await assertMayChange(tx, folder, perms, viewer.id);
    const parentId = patch.parentId === undefined ? folder.parentId : patch.parentId;
    if (patch.parentId !== undefined && patch.parentId !== null) {
      await assertFolderInProject(tx, folder.projectId, patch.parentId);
      const subtree = await subtreeOf(tx, id);
      if (subtree.ids.includes(patch.parentId)) {
        throw new DriveError(400, "invalid_move", "A folder can't go inside itself or one of its subfolders");
      }
      // Il tetto di profondità: la profondità del nuovo padre più l'altezza del sottoalbero spostato.
      if ((await folderPath(tx, patch.parentId)).length + subtree.height > DRIVE_FOLDER_MAX_DEPTH) throw tooDeep();
    }
    const nextName = name ?? folder.name;
    if (await siblingTaken(tx, folder.projectId, parentId, nextName, id)) throw nameTaken();
    try {
      await tx.update(driveFolders).set({ name: nextName, parentId, updatedAt: new Date() }).where(eq(driveFolders.id, id));
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
  });
  return folderView(db, viewer, id, perms);
}

/** Elimina una cartella VUOTA (lapide). Una sottocartella o un file vivi: 409 `folder_not_empty`. */
export async function deleteDriveFolder(db: Db, viewer: Viewer, id: string): Promise<void> {
  const { folder: seen, perms } = await visibleFolder(db, viewer, id);
  await db.transaction(async (tx) => {
    await lockDrive(tx, seen.projectId);
    const folder = await liveFolder(tx, id);
    if (!folder) throw notFound();
    await assertMayChange(tx, folder, perms, viewer.id);
    const [child] = await tx.select({ id: driveFolders.id }).from(driveFolders).where(and(eq(driveFolders.parentId, id), isNull(driveFolders.deletedAt))).limit(1);
    const [file] = await tx.select({ id: driveFiles.id }).from(driveFiles).where(and(eq(driveFiles.folderId, id), isNull(driveFiles.deletedAt))).limit(1);
    if (child || file) throw new DriveError(409, "folder_not_empty", "Only an empty folder can be deleted");
    await tx.update(driveFolders).set({ deletedAt: new Date(), deletedBy: viewer.id, updatedAt: new Date() }).where(eq(driveFolders.id, id));
  });
}

/**
 * Sposta un file CARICATO in un'altra cartella (null = la radice). Il proprio
 * con `drive.upload`, qualunque con `drive.manage` (la stessa regola di
 * `permissions.move` sulla riga). Se nella destinazione il nome c'è già, il
 * file diventa «Nome (2).ext» e `keptBoth` lo dice.
 */
export async function moveDriveFile(db: Db, viewer: Viewer, id: string, folderId: string | null): Promise<{ file: DriveFileRow; keptBoth: boolean }> {
  const seen = await visibleDriveFile(db, viewer, id);
  if (!seen) throw notFound();
  const f = seen.file;
  const perms = (await projectPermissionsFor(db, viewer, f.projectId)) ?? new Set<string>();
  if (f.source !== "upload") throw new DriveError(400, "invalid_move", "Only uploaded files go into folders");
  const may = perms.has("drive.manage") || (perms.has("drive.upload") && f.addedBy === viewer.id);
  if (!may) throw forbidden("You can't move this file");
  const keptBoth = await db.transaction(async (tx) => {
    await lockDrive(tx, f.projectId);
    if (folderId) await assertFolderInProject(tx, f.projectId, folderId);
    const [current] = await tx.select({ name: driveFiles.name, folderId: driveFiles.folderId }).from(driveFiles).where(and(eq(driveFiles.id, id), isNull(driveFiles.deletedAt)));
    if (!current) throw notFound();
    if (current.folderId === folderId) return false;
    const name = freeDriveName(current.name, await takenNames(tx, f.projectId, folderId, id));
    await tx.update(driveFiles).set({ folderId, name }).where(eq(driveFiles.id, id));
    return name !== current.name;
  });
  const r = (await visibleDriveFile(db, viewer, id))!;
  const [file] = await withDrivePaths(db, [driveRowOf(r, viewer, await drivePermsLookup(db, viewer))]);
  return { file: file!, keptBoth };
}
