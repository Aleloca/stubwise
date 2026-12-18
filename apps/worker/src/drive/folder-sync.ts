import { DriveFolderLinkGone, driveContentJobs, driveFileChunks, driveFiles, driveFolderLinks, insertDriveReference, type Db } from "@stubwise/db";
import { GOOGLE_EXPORT_MIME, listFolderFiles, listSubfolders, refreshAccessToken, type DriveListedFile } from "@stubwise/google";
import { loadGoogleAccountCredentials } from "@stubwise/google/credentials";
import { driveContentKindOf, driveFileTypeOf } from "@stubwise/shared";
import { folderLinkExpiredSql, serviceAccountAccessToken } from "@stubwise/notifications";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

/**
 * LA SINCRONIZZAZIONE DELLE CARTELLE GOOGLE COLLEGATE (area 6, F5b, B5; QB1 =
 * b, decisione del maintainer): al collegamento e a «Sincronizza ora» (una
 * richiesta, `sync_requested_at`) e una volta al giorno da sola, SEMPRE con
 * la casella di chi ha collegato la cartella. Sono letture: nessuna scrittura
 * verso Google.
 *
 * - Un LEASE per cartella (`lease_until`, preso con `FOR UPDATE SKIP LOCKED`):
 *   due giri non sincronizzano la stessa cartella insieme.
 * - Una cartella SCADUTA (`folderLinkExpiredSql`: la casella non c'è, è
 *   disattivata o senza `drive.readonly`, o chi l'ha collegata non ha più
 *   `drive.manage` nel progetto) resta FUORI dal claim: non occupa un posto
 *   del giro (review della F5b, punto 1: cinque scadute fermavano tutte le
 *   altre), e la richiesta resta per quando torna.
 * - Una cartella in ERRORE (Google 5xx/429, `invalid_grant`, credenziali
 *   illeggibili) non si riprova al giro dopo: il lease si allunga di
 *   {@link FOLDER_SYNC_ERROR_BACKOFF_MS} (niente refresh del token ogni 10 s),
 *   e l'errore resta in `sync_error`.
 * - I tetti: al più {@link FOLDER_SYNC_MAX_LINKS} cartelle per giro e
 *   {@link FOLDER_SYNC_MAX_FILES} file per cartella; le estrazioni le fa il
 *   job del contenuto al suo passo (un file nuovo nasce col suo job).
 * - Il prototipo (`data/drive/writes.ts`, `syncFolder`): un file nuovo entra
 *   (aggiunto da chi ha collegato); uno cambiato su Google torna in
 *   elaborazione; uno sparito diventa `deleted` (e perde il contenuto); i
 *   nascosti restano nascosti; un file già nel progetto aggiunto a mano resta
 *   com'è. Una lista TAGLIATA dal tetto non fa sparire niente.
 */

export const FOLDER_SYNC_MAX_LINKS = 5;
export const FOLDER_SYNC_MAX_FILES = 500;
export const FOLDER_SYNC_EVERY_MS = 24 * 3600_000;
export const FOLDER_SYNC_LEASE_MS = 10 * 60_000;
/** Dopo un errore la cartella aspetta un'ora prima del prossimo tentativo. */
export const FOLDER_SYNC_ERROR_BACKOFF_MS = 3600_000;

export interface FolderSyncClient {
  refreshAccessToken: typeof refreshAccessToken;
  listFolderFiles: typeof listFolderFiles;
  listSubfolders: typeof listSubfolders;
  /** Il token del service account dell'istanza (sviluppo prodotti, fetta 5, S6). */
  serviceAccountToken: (db: Db, encryptionKey: Buffer) => Promise<string | null>;
}
export const realFolderSyncClient: FolderSyncClient = {
  refreshAccessToken,
  listFolderFiles,
  listSubfolders,
  serviceAccountToken: async (db, key) => {
    const t = await serviceAccountAccessToken(db, key);
    return t.ok ? t.accessToken : null;
  },
};

/** Un file visto, con la sottocartella diretta che lo contiene (S7; null in cima). */
type SeenFile = DriveListedFile & { subfolder: string | null };

/** Al più tante sottocartelle per cartella; oltre, la lista è tagliata (review della #228, 5). */
export const FOLDER_SYNC_MAX_SUBFOLDERS = 50;

/**
 * I file di una cartella: in cima e, per una cartella del service account,
 * anche nelle sottocartelle DIRETTE (S7: le sottocartelle del modello tengono
 * i file). Un livello solo: una sotto-sottocartella non entra. Il tetto conta
 * i file di tutti i livelli insieme; uno in più del tetto dice che la lista è
 * tagliata. Più di {@link FOLDER_SYNC_MAX_SUBFOLDERS} sottocartelle rendono
 * la lista incompleta: allora niente sparisce.
 */
async function listFilesOf(client: FolderSyncClient, link: Link, accessToken: string, cap: number): Promise<{ files: SeenFile[]; subfoldersComplete: boolean }> {
  const out: SeenFile[] = (await client.listFolderFiles({ accessToken, folderId: link.googleFolderId, max: cap })).map((f) => ({ ...f, subfolder: null }));
  if (!link.viaServiceAccount) return { files: out, subfoldersComplete: true };
  const subs = await client.listSubfolders({ accessToken, parentId: link.googleFolderId, max: FOLDER_SYNC_MAX_SUBFOLDERS + 1 });
  for (const sub of subs.slice(0, FOLDER_SYNC_MAX_SUBFOLDERS)) {
    if (out.length >= cap) break;
    const files = await client.listFolderFiles({ accessToken, folderId: sub.id, max: cap - out.length });
    out.push(...files.map((f) => ({ ...f, subfolder: sub.name })));
  }
  return { files: out.slice(0, cap), subfoldersComplete: subs.length <= FOLDER_SYNC_MAX_SUBFOLDERS };
}

export interface FolderSyncDeps {
  db: Db;
  encryptionKey: Buffer;
  client?: FolderSyncClient;
  now?: () => Date;
  log?: (m: string) => void;
  maxLinks?: number;
  maxFiles?: number;
}

type Link = typeof driveFolderLinks.$inferSelect;

/** Prende (col lease) le cartelle da sincronizzare: chieste, mai sincronizzate, o vecchie di un giorno. */
async function claimLinks(deps: FolderSyncDeps, now: Date): Promise<Link[]> {
  const lease = new Date(now.getTime() + FOLDER_SYNC_LEASE_MS);
  const dueBefore = new Date(now.getTime() - FOLDER_SYNC_EVERY_MS);
  return deps.db.transaction(async (tx) => {
    const due = await tx
      .select({ id: driveFolderLinks.id })
      .from(driveFolderLinks)
      .where(
        sql`(${driveFolderLinks.syncRequestedAt} is not null or ${driveFolderLinks.syncedAt} is null or ${driveFolderLinks.syncedAt} < ${dueBefore.toISOString()}::timestamptz)
          and (${driveFolderLinks.leaseUntil} is null or ${driveFolderLinks.leaseUntil} < ${now.toISOString()}::timestamptz)
          and not ${folderLinkExpiredSql(driveFolderLinks)}`,
      )
      .orderBy(sql`${driveFolderLinks.syncRequestedAt} asc nulls last`, sql`${driveFolderLinks.syncedAt} asc nulls first`)
      .limit(deps.maxLinks ?? FOLDER_SYNC_MAX_LINKS)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    return tx.update(driveFolderLinks).set({ leaseUntil: lease }).where(inArray(driveFolderLinks.id, due.map((d) => d.id))).returning();
  });
}

/** Una cartella, con la casella di chi l'ha collegata. Ritorna i file nuovi, cambiati e spariti. */
async function syncOne(deps: FolderSyncDeps, link: Link, now: Date): Promise<{ added: number; changed: number; deleted: number } | "expired"> {
  const client = deps.client ?? realFolderSyncClient;
  if (!link.accountId && !link.viaServiceAccount) return "expired";
  // Di nuovo qui: fra il claim e la lettura la casella o il permesso possono essere cambiati.
  const [state] = await deps.db.select({ expired: folderLinkExpiredSql(driveFolderLinks) }).from(driveFolderLinks).where(eq(driveFolderLinks.id, link.id));
  if (!state || state.expired) return "expired";
  let accessToken: string;
  if (link.viaServiceAccount) {
    // Sviluppo prodotti, fetta 5 (S6): la cartella del service account si legge con l'account dell'istanza.
    const token = await client.serviceAccountToken(deps.db, deps.encryptionKey);
    if (!token) return "expired";
    accessToken = token;
  } else {
    const credentials = await loadGoogleAccountCredentials(deps.db, deps.encryptionKey, link.accountId!);
    if (!credentials) return "expired";
    accessToken = (await client.refreshAccessToken({ clientId: credentials.clientId, clientSecret: credentials.clientSecret, refreshToken: credentials.refreshToken })).accessToken;
  }
  const max = deps.maxFiles ?? FOLDER_SYNC_MAX_FILES;
  // Uno in più del tetto: dice se la lista è stata tagliata (allora niente sparisce).
  const { files: listed, subfoldersComplete } = await listFilesOf(client, link, accessToken, max + 1);
  const complete = listed.length <= max && subfoldersComplete;
  const seen = listed.slice(0, max);

  const existing = await deps.db
    .select({ id: driveFiles.id, googleFileId: driveFiles.googleFileId, folderLinkId: driveFiles.folderLinkId, modifiedAt: driveFiles.modifiedAt, unavailable: driveFiles.unavailable, mime: driveFiles.mime, subfolder: driveFiles.googleSubfolderName })
    .from(driveFiles)
    .where(and(eq(driveFiles.projectId, link.projectId), eq(driveFiles.source, "google"), isNull(driveFiles.deletedAt)));
  const byGoogleId = new Map(existing.map((f) => [f.googleFileId!, f]));
  let added = 0;
  let changed = 0;
  for (const file of seen) {
    const ref = byGoogleId.get(file.id);
    if (!ref) {
      await insertDriveReference(deps.db, {
        projectId: link.projectId,
        addedBy: link.linkedBy,
        googleAccountId: link.accountId,
        folderLinkId: link.id,
        googleSubfolderName: file.subfolder,
        file,
        type: driveFileTypeOf(file.mimeType),
        extractable: extractable(file),
      });
      added += 1;
      continue;
    }
    // Spostato qui da un'altra cartella collegata, che l'ha già dato per
    // sparito: passa a questa, letto con la casella di chi l'ha collegata.
    if (ref.folderLinkId !== null && ref.folderLinkId !== link.id && ref.unavailable === "deleted") {
      await deps.db.transaction(async (tx) => {
        await tx
          .update(driveFiles)
          .set({ folderLinkId: link.id, googleAccountId: link.accountId, googleSubfolderName: file.subfolder, name: file.name, modifiedAt: file.modifiedAt, unavailable: null, contentStatus: extractable(file) ? "pending" : "unsupported", contentReason: null })
          .where(eq(driveFiles.id, ref.id));
        if (extractable(file)) await tx.insert(driveContentJobs).values({ fileId: ref.id }).onConflictDoNothing();
      });
      changed += 1;
      continue;
    }
    // Aggiunto a mano, o da un'altra cartella: resta com'è.
    if (ref.folderLinkId !== link.id) continue;
    const moved = file.modifiedAt !== null && (ref.modifiedAt === null || file.modifiedAt.getTime() !== ref.modifiedAt.getTime());
    const resorted = ref.subfolder !== file.subfolder;
    if (!moved && ref.unavailable === null) {
      // Spostato fra le sottocartelle della stessa cartella, senza modifiche: cambia solo dove sta.
      if (resorted) await deps.db.update(driveFiles).set({ googleSubfolderName: file.subfolder }).where(eq(driveFiles.id, ref.id));
      continue;
    }
    await deps.db.transaction(async (tx) => {
      await tx
        .update(driveFiles)
        .set({ name: file.name, modifiedAt: file.modifiedAt, unavailable: null, googleSubfolderName: file.subfolder, ...(extractable(file) ? { contentStatus: "pending" as const, contentReason: null } : {}) })
        .where(eq(driveFiles.id, ref.id));
      if (extractable(file)) await tx.insert(driveContentJobs).values({ fileId: ref.id }).onConflictDoNothing();
    });
    changed += 1;
  }

  let deleted = 0;
  if (complete) {
    const live = new Set(seen.map((f) => f.id));
    const gone = existing.filter((f) => f.folderLinkId === link.id && f.unavailable === null && !live.has(f.googleFileId!)).map((f) => f.id);
    if (gone.length > 0) {
      // Sparito da Google: non disponibile, e il suo testo se ne va (B2).
      await deps.db.transaction(async (tx) => {
        await tx.update(driveFiles).set({ unavailable: "deleted", contentText: null, summary: null }).where(inArray(driveFiles.id, gone));
        await tx.delete(driveFileChunks).where(inArray(driveFileChunks.fileId, gone));
      });
      deleted = gone.length;
    }
  }
  await deps.db.update(driveFolderLinks).set({ syncedAt: now, syncRequestedAt: null, leaseUntil: null, syncError: null }).where(eq(driveFolderLinks.id, link.id));
  return { added, changed, deleted };
}

function extractable(file: DriveListedFile): boolean {
  return driveContentKindOf(GOOGLE_EXPORT_MIME[file.mimeType] ?? file.mimeType) !== null;
}

/** Un giro: le cartelle dovute, una alla volta. Non lancia; ritorna quante ne ha sincronizzate. */
export async function syncDueFolderLinks(deps: FolderSyncDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const log = deps.log ?? (() => {});
  const links = await claimLinks(deps, now);
  let synced = 0;
  for (const link of links) {
    try {
      const out = await syncOne(deps, link, now).catch((err: unknown) => {
        if (err instanceof DriveFolderLinkGone) return "gone" as const;
        throw err;
      });
      if (out === "gone") {
        // Scollegata a metà giro: lo scollegamento ha già tolto i suoi file.
        log(`[drive] cartella ${link.id} scollegata durante la sincronizzazione`);
        continue;
      }
      if (out === "expired") {
        // Scaduta fra il claim e la lettura (o credenziali illeggibili): non si
        // legge; la richiesta resta, e il lease fa da backoff.
        await deps.db.update(driveFolderLinks).set({ leaseUntil: new Date(now.getTime() + FOLDER_SYNC_ERROR_BACKOFF_MS), syncError: "expired" }).where(eq(driveFolderLinks.id, link.id));
        continue;
      }
      synced += 1;
      log(`[drive] cartella ${link.id}: ${out.added} nuovi, ${out.changed} cambiati, ${out.deleted} spariti`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`[drive] cartella ${link.id} non sincronizzata: ${message}`);
      await deps.db.update(driveFolderLinks).set({ leaseUntil: new Date(now.getTime() + FOLDER_SYNC_ERROR_BACKOFF_MS), syncError: message.slice(0, 500) }).where(eq(driveFolderLinks.id, link.id));
    }
  }
  return synced;
}

/** Il poller: un giro ogni `intervalSeconds`, mai due insieme nello stesso processo (il lease copre più worker). */
export function startFolderSyncPoller(opts: FolderSyncDeps & { intervalSeconds: number; signal: AbortSignal }): () => void {
  if (opts.intervalSeconds <= 0) return () => {};
  let running = false;
  const timer = setInterval(() => {
    if (running || opts.signal.aborted) return;
    running = true;
    void syncDueFolderLinks(opts)
      .catch((err: unknown) => opts.log?.(`[drive] giro delle cartelle non riuscito: ${String(err)}`))
      .finally(() => {
        running = false;
      });
  }, opts.intervalSeconds * 1000);
  const stop = () => clearInterval(timer);
  opts.signal.addEventListener("abort", stop, { once: true });
  return stop;
}
