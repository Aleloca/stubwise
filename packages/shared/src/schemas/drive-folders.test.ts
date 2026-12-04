import { describe, expect, it } from "vitest";
import { driveFileRowSchema } from "./drive.js";
import {
  createDriveFolderBodySchema,
  driveFolderContentsSchema,
  driveFolderSchema,
  moveDriveFileBodySchema,
  updateDriveFolderBodySchema,
} from "./drive-folders.js";

// Le cartelle del Drive (fetta 1 di clienti e cartelle, 4 dic 2026).

const PROJECT = "7f1c2a1e-0000-4000-8000-0000000000b1";
const DIR = "7f1c2a1e-0000-4000-8000-0000000000c1";

/** Una riga del Drive com'è OGGI (prima delle cartelle): senza `driveFolderId` né `driveFolderPath`. */
const todayRow = {
  id: "7f1c2a1e-0000-4000-8000-0000000000b2",
  code: "AUD-F3",
  projectId: PROJECT,
  name: "Contratto.pdf",
  mime: "application/pdf",
  type: "pdf",
  sizeBytes: 10,
  addedById: null,
  addedAt: "2026-11-11T10:00:00.000Z",
};

describe("schemi delle cartelle del Drive", () => {
  it("una riga del Drive senza `driveFolderId` né `driveFolderPath` si legge con null (un server di prima)", () => {
    expect(driveFileRowSchema.parse(todayRow)).toMatchObject({ driveFolderId: null, driveFolderPath: null });
  });

  it("una riga con `permissions` di prima, senza `move`, si legge con `move` false", () => {
    const row = driveFileRowSchema.parse({ ...todayRow, permissions: { delete: true, remove: false, hide: false, retry: false } });
    expect(row.permissions).toMatchObject({ delete: true, move: false });
    expect(driveFileRowSchema.parse(todayRow).permissions.move).toBe(false);
  });

  it("una cartella senza `clientId` né `permissions` si legge coi default", () => {
    const f = driveFolderSchema.parse({ id: DIR, projectId: PROJECT, parentId: null, name: "Contratti", createdById: null, createdAt: "2026-12-04T10:00:00.000Z" });
    expect(f).toMatchObject({ clientId: null, permissions: { rename: false, move: false, delete: false } });
    expect(driveFolderContentsSchema.parse({ folder: null, path: [], folders: [], files: [todayRow] }).files[0]!.driveFolderId).toBeNull();
  });

  it("`updateDriveFolderBodySchema` rifiuta un corpo vuoto, accetta il solo nome o il solo padre (anche null)", () => {
    expect(updateDriveFolderBodySchema.safeParse({}).success).toBe(false);
    expect(updateDriveFolderBodySchema.safeParse({ name: "Accordi" }).success).toBe(true);
    expect(updateDriveFolderBodySchema.safeParse({ parentId: null }).success).toBe(true);
    expect(updateDriveFolderBodySchema.safeParse({ parentId: DIR }).success).toBe(true);
  });

  it("il nome di una cartella vuoto dopo il trim è rifiutato, e anche oltre 255 caratteri", () => {
    expect(createDriveFolderBodySchema.safeParse({ parentId: null, name: "   " }).success).toBe(false);
    expect(createDriveFolderBodySchema.safeParse({ parentId: null, name: "x".repeat(256) }).success).toBe(false);
    expect(createDriveFolderBodySchema.parse({ parentId: null, name: "  Contratti " }).name).toBe("Contratti");
    expect(updateDriveFolderBodySchema.safeParse({ name: " " }).success).toBe(false);
  });

  it("spostare un file vuole `folderId` esplicito (null = radice)", () => {
    expect(moveDriveFileBodySchema.safeParse({}).success).toBe(false);
    expect(moveDriveFileBodySchema.parse({ folderId: null })).toEqual({ folderId: null });
  });
});
