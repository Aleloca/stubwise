import { z } from "zod";

/**
 * Sviluppo prodotti, fetta 5: le regole PURE della cartella madre e del modello
 * delle sottocartelle, uguali per server e app.
 */

/** Il massimo di sottocartelle del modello (S3, il CHECK della 0275). */
export const DRIVE_SUBFOLDERS_MAX = 20;
export const DRIVE_SUBFOLDER_NAME_MAX = 100;

const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * L'id di una cartella di Google Drive da ciò che si incolla (D2): il link
 * della cartella (`…/drive/folders/<id>`, anche con `/u/0/` o i parametri),
 * un link con `?id=<id>`, o l'id da solo. Null se non è una cartella.
 */
export function parseDriveFolderLink(input: string): string | null {
  const text = input.trim();
  if (ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.hostname !== "drive.google.com") return null;
  const m = /\/folders\/([A-Za-z0-9_-]+)/.exec(url.pathname);
  const id = m?.[1] ?? url.searchParams.get("id");
  return id && ID_RE.test(id) ? id : null;
}

/** Il link di una cartella dal suo id. */
export const driveFolderUrl = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;

export type SubfolderTemplateError = "too_many" | "empty_name" | "name_too_long" | "slash_in_name" | "duplicate_name";

/**
 * Il modello delle sottocartelle (S3): un livello, al più 20 nomi, ognuno non
 * vuoto, al più 100 caratteri, senza `/`, unici senza maiuscole. I nomi si
 * tengono così come sono, tolti gli spazi ai bordi.
 */
export function checkSubfolderTemplate(names: readonly string[]): { ok: true; names: string[] } | { ok: false; error: SubfolderTemplateError; index: number } {
  if (names.length > DRIVE_SUBFOLDERS_MAX) return { ok: false, error: "too_many", index: DRIVE_SUBFOLDERS_MAX };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of names.entries()) {
    const name = raw.trim();
    if (name === "") return { ok: false, error: "empty_name", index };
    if (name.length > DRIVE_SUBFOLDER_NAME_MAX) return { ok: false, error: "name_too_long", index };
    if (name.includes("/")) return { ok: false, error: "slash_in_name", index };
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) return { ok: false, error: "duplicate_name", index };
    seen.add(key);
    out.push(name);
  }
  return { ok: true, names: out };
}

/** Le impostazioni Drive di un progetto: la madre, il modello e se il service account c'è (l'email, mai la chiave). */
export const projectDriveSettingsSchema = z.object({
  parentFolder: z.object({ id: z.string(), name: z.string(), url: z.string() }).nullable(),
  subfolders: z.array(z.string()),
  serviceAccount: z.object({ configured: z.boolean(), email: z.string().nullable().default(null) }),
});
export type ProjectDriveSettings = z.infer<typeof projectDriveSettingsSchema>;

/** Cambiare le impostazioni: la madre (un link, un id, o null per toglierla) e il modello. */
export const projectDriveSettingsPatchSchema = z.object({
  parentFolder: z.string().max(2000).nullable().optional(),
  subfolders: z.array(z.string().max(500)).max(100).optional(),
});

/** La cartella Google di un traguardo, come la vede chi guarda il traguardo. */
export const milestoneDriveFolderSchema = z.object({
  linkId: z.string(),
  name: z.string(),
  url: z.string(),
  viaServiceAccount: z.boolean().default(false),
});
export type MilestoneDriveFolder = z.infer<typeof milestoneDriveFolderSchema>;
