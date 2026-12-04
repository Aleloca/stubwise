import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { driveFiles, driveFolders, projects } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0257 (cartelle del Drive, fetta 1 di clienti e cartelle del
 * Drive, 4 dic 2026): `drive_folders` con la lapide, `drive_files.folder_id`,
 * e il nome dei file caricati unico PER CARTELLA (prima: per progetto).
 */
let t: TestDb;
let projectId: string;
beforeAll(async () => {
  t = await startTestDb();
  const [p] = await t.db.insert(projects).values({ name: "Cartelle", slug: `cartelle-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  projectId = p!.id;
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

let n = 1;
const folder = async (name: string, parentId: string | null = null) =>
  (await t.db.insert(driveFolders).values({ projectId, parentId, name }).returning())[0]!.id;
const upload = (name: string, folderId: string | null) =>
  t.db.insert(driveFiles).values({ projectId, number: n++, name, mime: "application/pdf", type: "pdf", sizeBytes: 1, storageKey: `k/${randomUUID()}`, folderId });
/** Il codice dell'errore di Postgres (drizzle lo avvolge in `cause`). */
const pgCode = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
};

describe("migrazione 0257", () => {
  it("due cartelle sorelle vive «Contratti»/«contratti» violano l'unicità; dopo la lapide della prima la seconda entra", async () => {
    const first = await folder("Contratti");
    expect(await pgCode(folder("contratti"))).toBe("23505");
    await t.db.update(driveFolders).set({ deletedAt: new Date() }).where(eq(driveFolders.id, first));
    await expect(folder("contratti")).resolves.toBeTruthy();
  });

  it("lo stesso nome sotto due padri diversi è ammesso", async () => {
    const a = await folder("A-padre");
    const b = await folder("B-padre");
    await folder("2026", a);
    await expect(folder("2026", b)).resolves.toBeTruthy();
    expect(await pgCode(folder("2026", a))).toBe("23505");
  });

  it("due `a.pdf` in due cartelle diverse entrano; nella stessa cartella no; alla radice no", async () => {
    const x = await folder("X");
    const y = await folder("Y");
    await upload("a.pdf", x);
    await expect(upload("A.pdf", y)).resolves.toBeTruthy();
    expect(await pgCode(upload("a.pdf", x))).toBe("23505");
    await upload("radice.pdf", null);
    expect(await pgCode(upload("RADICE.pdf", null))).toBe("23505");
  });

  it("un riferimento Google con `folder_id` non nullo è rifiutato dal CHECK", async () => {
    const g = await folder("G");
    const code = await pgCode(
      t.db.insert(driveFiles).values({ projectId, number: n++, source: "google", googleFileId: `g-${randomUUID()}`, name: "doc", mime: "application/vnd.google-apps.document", type: "document", folderId: g }),
    );
    expect(code).toBe("23514");
  });

  it("`folder_id` deve puntare a una cartella che esiste", async () => {
    expect(await pgCode(upload("orfano.pdf", randomUUID()))).toBe("23503");
  });
});
