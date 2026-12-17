import type { Db } from "@stubwise/db";
import { GoogleApiError, getFolderForCreation, type FetchImpl } from "@stubwise/google";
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
  | "parent_unreachable";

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
