import { z } from "zod";
import { driveFileRowSchema } from "./drive.js";
import { personRefSchema } from "./person-ref.js";

/**
 * Le cartelle NATIVE del Drive di un progetto (fetta 1 di clienti e cartelle
 * del Drive, 4 dic 2026; design `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`).
 * Non sono le cartelle Google collegate (`driveFolderLinkSchema`, «folder»
 * nel codice di prima): queste si chiamano sempre `driveFolder`.
 * Importa da `drive.ts`, mai il contrario (`load-isolated.test.ts`).
 * I permessi di una riga li calcola il server; il client li legge.
 */

/**
 * Il tetto di profondità dell'albero (review della fetta 1): una cartella alla
 * radice è al livello 1, e nessuna cartella sta oltre il 32°. Creare o
 * spostare oltre è 400 `too_deep` (per uno spostamento contano la profondità
 * del padre più l'altezza del sottoalbero spostato).
 */
export const DRIVE_FOLDER_MAX_DEPTH = 32;

/** I file che il contenuto di una cartella porta al più, per nome; oltre, `truncated`. */
export const DRIVE_FOLDER_FILES_MAX = 500;

/** Rinominare, spostare, eliminare: con `drive.upload` la PROPRIA cartella senza elementi altrui, altrimenti `drive.manage`. */
export const driveFolderPermissionsSchema = z.object({
  rename: z.boolean().default(false),
  move: z.boolean().default(false),
  delete: z.boolean().default(false),
});
export type DriveFolderPermissions = z.infer<typeof driveFolderPermissionsSchema>;

/** Il nome di una cartella: 1–255 caratteri dopo il trim (il server lo ripulisce ancora con `displayFileName`). */
export const driveFolderNameSchema = z.string().trim().min(1).max(255);

export const driveFolderSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** Null = la radice del Drive. */
  parentId: z.uuid().nullable(),
  name: z.string(),
  /** Valorizzato solo sulla cartella radice di un cliente (fetta 2). */
  clientId: z.uuid().nullable().default(null),
  /** Chi l'ha creata; un segnaposto `hidden-<n>` per chi non conosce quella persona (registro, A11 r.1414). */
  createdById: personRefSchema.nullable(),
  createdAt: z.iso.datetime(),
  permissions: driveFolderPermissionsSchema.default({ rename: false, move: false, delete: false }),
});
export type DriveFolder = z.infer<typeof driveFolderSchema>;

/** Il percorso dalla radice alla cartella, radice del Drive esclusa (le briciole). */
export const driveFolderPathSchema = z.array(z.object({ id: z.uuid(), name: z.string() }));
export type DriveFolderPath = z.infer<typeof driveFolderPathSchema>;

/** Il contenuto di una cartella: le sottocartelle vive e i file caricati. `folder` null = la radice. */
export const driveFolderContentsSchema = z.object({
  folder: driveFolderSchema.nullable(),
  path: driveFolderPathSchema.default([]),
  folders: z.array(driveFolderSchema).default([]),
  files: z.array(driveFileRowSchema).default([]),
  /** Ci sono più di `DRIVE_FOLDER_FILES_MAX` file: `files` ne porta i primi per nome (review della fetta 1). Additivo. */
  truncated: z.boolean().default(false),
});
export type DriveFolderContents = z.infer<typeof driveFolderContentsSchema>;

/** Tutto l'albero vivo di un progetto (il selettore di «Sposta»). */
export const driveFolderListSchema = z.object({ items: z.array(driveFolderSchema).default([]) });
export type DriveFolderList = z.infer<typeof driveFolderListSchema>;

export const createDriveFolderBodySchema = z.object({
  parentId: z.uuid().nullable(),
  name: driveFolderNameSchema,
});
export type CreateDriveFolderInput = z.input<typeof createDriveFolderBodySchema>;

/** Rinomina e/o sposta (`parentId` null = alla radice); almeno uno dei due. */
export const updateDriveFolderBodySchema = z
  .object({
    name: driveFolderNameSchema.optional(),
    parentId: z.uuid().nullable().optional(),
  })
  .refine((b) => b.name !== undefined || b.parentId !== undefined, { message: "name or parentId required" });
export type UpdateDriveFolderInput = z.input<typeof updateDriveFolderBodySchema>;

/** Sposta un file caricato; `folderId` null = alla radice. */
export const moveDriveFileBodySchema = z.object({ folderId: z.uuid().nullable() });
export type MoveDriveFileInput = z.input<typeof moveDriveFileBodySchema>;

/** La risposta dello spostamento di un file: `keptBoth` se nella destinazione il nome c'era già. */
export const driveMoveResultSchema = z.object({
  file: driveFileRowSchema,
  keptBoth: z.boolean().default(false),
});
export type DriveMoveResult = z.infer<typeof driveMoveResultSchema>;

/** La querystring del contenuto di una cartella e del caricamento (assente = la radice). */
export const driveFolderQuerySchema = z.object({ folderId: z.uuid().optional() });
