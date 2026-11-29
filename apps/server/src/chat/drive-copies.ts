import { randomUUID } from "node:crypto";
import { chatMessageAttachments, type Db } from "@stubwise/db";
import { projectViewerIds } from "@stubwise/notifications";
import { CHAT_ATTACHMENT_MAX_BYTES, chatAttachmentAllowed } from "@stubwise/shared";
import { visibleDriveFile } from "../drive/service.js";
import { StorageObjectNotFound, type ObjectStorage } from "../storage/index.js";
import { removeOrRecordOrphan } from "../storage/orphans.js";
import { channelReaderIds, type ChannelRow, type ChatViewer } from "./access.js";
import { ChatAttachmentError } from "./attachments.js";

/**
 * «From the project's Drive» nel composer della Chat (29 nov 2026, scelta del
 * maintainer): un messaggio allega file del Drive dei progetti.
 *
 * ⚠️ È una COPIA, non un riferimento. Al momento dell'invio l'oggetto del
 * Drive si copia sotto una chiave della Chat (`chat/<canale>/<id>/…`) e
 * diventa un allegato del messaggio come uno caricato: lo stesso download
 * firmato, la stessa potatura col messaggio, nessuna migrazione. È il verso
 * opposto di «Save to Drive» (`saveAttachmentToDrive`, anche lì una copia).
 * Il prezzo, accettato: eliminare o nascondere il file nel Drive DOPO non lo
 * toglie dai messaggi già mandati. Un riferimento avrebbe voluto un controllo
 * a ogni lettura, per ogni lettore, e un oggetto condiviso fra due cicli di
 * vita (la Chat pota i suoi).
 *
 * LA REGOLA, che rende la copia accettabile: la copia resta nella storia del
 * canale, e la Chat non filtra la storia per data di ingresso (chi entra dopo
 * legge e scarica i messaggi di prima). Quindi non basta che i lettori di
 * OGGI vedano il file: deve vederlo anche chi potrà leggere domani. Perciò
 * (revisione di sicurezza della #162, I1):
 * - in un canale di PROGETTO (aperto, «general» o privato) si allegano SOLO
 *   file del progetto del canale: chi lo legge, oggi o domani, vede il
 *   progetto per costruzione (`channelReaderIds` lo filtra così);
 * - in un canale GENERALE (aperto o privato) nessun file del Drive: l'aperto
 *   lo legge chiunque, nel privato chi lo gestisce può invitare chiunque dopo
 *   (`drive_file_not_shareable`);
 * - in un DM sì, se ogni partecipante vede il file: le persone di un DM non
 *   cambiano (`dm_key`).
 * Un file NASCOSTO (lo vede solo chi gestisce il Drive) non si allega mai, e
 * nemmeno un riferimento Google (non abbiamo i byte: si cita con «#»).
 * Chi scrive deve vedere il file; uno che non vede è 400 come uno che non c'è.
 *
 * Limiti accettati: il controllo è all'invio (TOCTOU: un file nascosto o un
 * permesso tolto nell'istante fra il controllo e la copia non la ferma), e le
 * copie non hanno una quota propria oltre al tetto di 10 allegati da 25 MB
 * per messaggio (non contano nei 200 MB dei sospesi: non sono mai sospese).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface DriveCopy {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
}

function sanitizeForKey(filename: string): string {
  const cleaned = filename.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned : "file";
}

/**
 * Controlla e COPIA i file del Drive per un messaggio di `channel`, PRIMA
 * della transazione del messaggio (lo storage non è transazionale). Uno solo
 * che non va e non si copia niente. Se poi il messaggio non nasce, chi chiama
 * toglie le copie con {@link dropDriveCopies}.
 */
export async function copyDriveFilesForChat(
  db: Db,
  storage: ObjectStorage | null,
  viewer: ChatViewer,
  channel: ChannelRow,
  driveFileIds: readonly string[],
): Promise<DriveCopy[]> {
  const unique = [...new Set(driveFileIds)];
  if (unique.length === 0) return [];
  if (!storage) throw new ChatAttachmentError(400, "storage_not_configured", "Object storage is not configured");
  // Solo un DM ha un insieme di lettori che non cambia: lì si controlla persona per persona.
  const dmReaders = channel.kind === "dm" ? await channelReaderIds(db, channel) : null;
  const viewersByProject = new Map<string, Set<string>>();
  const sources: { filename: string; mimeType: string; sizeBytes: number; storageKey: string }[] = [];
  for (const id of unique) {
    const r = await visibleDriveFile(db, viewer, id);
    if (!r) throw new ChatAttachmentError(400, "invalid_drive_files", "Attach files of a Drive you can see");
    const file = r.file;
    if (file.source !== "upload" || !file.storageKey) {
      throw new ChatAttachmentError(400, "drive_file_not_copyable", "A Google file can't be attached: cite it with #");
    }
    if (file.hidden) throw new ChatAttachmentError(400, "drive_file_not_shareable", "A hidden file can't be attached");
    if (channel.kind === "project") {
      if (file.projectId !== channel.projectId) {
        throw new ChatAttachmentError(400, "drive_file_not_shareable", "In a project channel, attach files of that project's Drive");
      }
    } else if (channel.kind === "general") {
      throw new ChatAttachmentError(400, "drive_file_not_shareable", "Drive files can't be attached in a general channel");
    } else {
      let viewers = viewersByProject.get(file.projectId);
      if (!viewers) {
        viewers = new Set(await projectViewerIds(db, file.projectId));
        viewersByProject.set(file.projectId, viewers);
      }
      for (const reader of dmReaders ?? []) {
        if (!viewers.has(reader)) {
          throw new ChatAttachmentError(400, "drive_file_not_shareable", "Someone in this conversation can't see this file");
        }
      }
    }
    // Il peso lo conosce il Drive: senza (una riga vecchia, un'anomalia) non si copia alla cieca.
    if (file.sizeBytes === null || file.sizeBytes === undefined) {
      throw new ChatAttachmentError(400, "drive_file_not_copyable", "This Drive file has no known size");
    }
    if (file.sizeBytes > CHAT_ATTACHMENT_MAX_BYTES) throw new ChatAttachmentError(413, "file_too_large", "File exceeds the 25 MB limit");
    if (!chatAttachmentAllowed(file.name, file.mime)) throw new ChatAttachmentError(400, "unsupported_type", "Unsupported file type");
    sources.push({ filename: file.name, mimeType: file.mime, sizeBytes: file.sizeBytes, storageKey: file.storageKey });
  }
  const copies: DriveCopy[] = [];
  try {
    for (const src of sources) {
      const id = randomUUID();
      const storageKey = `chat/${channel.id}/${id}/${sanitizeForKey(src.filename)}`;
      try {
        await storage.copyObject(src.storageKey, storageKey);
      } catch (error) {
        await removeOrRecordOrphan(db, storage, storageKey, "chat_drive_copy_failed");
        // In gara con l'eliminazione del file: non c'è più.
        if (error instanceof StorageObjectNotFound) throw new ChatAttachmentError(400, "invalid_drive_files", "A Drive file is no longer there");
        throw error;
      }
      copies.push({ id, filename: src.filename, mimeType: src.mimeType, sizeBytes: src.sizeBytes, storageKey });
    }
  } catch (error) {
    await dropDriveCopies(db, storage, copies);
    throw error;
  }
  return copies;
}

/** Le copie diventano allegati del messaggio, dopo quelli caricati (`from`: la prima posizione libera). */
export async function bindDriveCopies(
  tx: Tx,
  viewer: ChatViewer,
  channelId: string,
  messageId: string,
  copies: readonly DriveCopy[],
  from: number,
): Promise<string[]> {
  if (copies.length === 0) return [];
  await tx.insert(chatMessageAttachments).values(
    copies.map((c, i) => ({
      id: c.id,
      channelId,
      messageId,
      uploaderId: viewer.id,
      filename: c.filename,
      mimeType: c.mimeType,
      sizeBytes: c.sizeBytes,
      storageKey: c.storageKey,
      position: from + i,
    })),
  );
  return copies.map((c) => c.filename);
}

/** Toglie le copie di un messaggio che non è nato: niente oggetti senza riga. */
export async function dropDriveCopies(db: Db, storage: ObjectStorage | null, copies: readonly DriveCopy[]): Promise<void> {
  if (!storage) return;
  for (const c of copies) await removeOrRecordOrphan(db, storage, c.storageKey, "chat_drive_copy_unbound");
}
