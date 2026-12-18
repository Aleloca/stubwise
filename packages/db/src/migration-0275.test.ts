import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { driveFolderCreations, driveFolderLinks, instanceSettings, milestones, projects } from "./schema.js";
import { expectSqlState, seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0275 (Sviluppo prodotti, fetta 5, piano
 * `docs/plans/2026-12-18-sviluppo-prodotti-5-drive-plan.md`): la cartella del
 * traguardo, il service account dell'istanza, la madre e il modello del
 * progetto, la creazione idempotente.
 */
let t: TestDb;
let projectId: string;
let otherProjectId: string;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedTicket(t.db));
  ({ projectId: otherProjectId } = await seedTicket(t.db));
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const milestone = async (pid = projectId) => (await t.db.insert(milestones).values({ projectId: pid, name: `M ${randomUUID().slice(0, 4)}` }).returning())[0]!.id;
const link = async (over: Partial<typeof driveFolderLinks.$inferInsert> = {}) =>
  (await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `g-${randomUUID()}`, name: "Cartella", ...over }).returning())[0]!;

describe("migrazione 0275: la cartella del traguardo", () => {
  it("una cartella si lega a un traguardo del suo progetto, mai a uno di un altro (FK composta)", async () => {
    const m = await milestone();
    expect((await link({ milestoneId: m })).milestoneId).toBe(m);
    await expectSqlState(t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `g-${randomUUID()}`, name: "X", milestoneId: await milestone(otherProjectId) }), "23503");
  });

  it("una cartella per traguardo", async () => {
    const m = await milestone();
    await link({ milestoneId: m });
    await expectSqlState(t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `g-${randomUUID()}`, name: "Y", milestoneId: m }), "23505");
  });

  it("eliminare il traguardo slega la cartella, che resta collegata al progetto", async () => {
    const m = await milestone();
    const l = await link({ milestoneId: m });
    await t.db.delete(milestones).where(eq(milestones.id, m));
    const [after] = await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, l.id));
    expect(after).toMatchObject({ projectId, milestoneId: null });
  });

  it("una cartella del service account non ha casella (CHECK), e il default è false", async () => {
    expect((await link()).viaServiceAccount).toBe(false);
    expect((await link({ viaServiceAccount: true })).accountId).toBeNull();
    await expectSqlState(
      t.db.execute(sql`insert into drive_folder_links (project_id, google_folder_id, name, via_service_account, account_id) values (${projectId}, ${`g-${randomUUID()}`}, 'Z', true, gen_random_uuid())`),
      "23514",
    );
  });
});

describe("migrazione 0275: il service account e il progetto", () => {
  it("la chiave, l'email e la data: tutte o nessuna", async () => {
    await t.db.execute(sql`insert into instance_settings (id) values (1) on conflict do nothing`);
    await expectSqlState(t.db.update(instanceSettings).set({ googleSaKeyEncrypted: "x" }).where(eq(instanceSettings.id, 1)), "23514");
    await t.db.update(instanceSettings).set({ googleSaKeyEncrypted: "x", googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() }).where(eq(instanceSettings.id, 1));
    await t.db.update(instanceSettings).set({ googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null }).where(eq(instanceSettings.id, 1));
  });

  it("una cartella è la madre di un progetto solo (indice unico parziale)", async () => {
    const parent = `P-${randomUUID()}`;
    await t.db.update(projects).set({ driveParentFolderId: parent }).where(eq(projects.id, otherProjectId));
    await expectSqlState(t.db.update(projects).set({ driveParentFolderId: parent }).where(eq(projects.id, projectId)), "23505");
    await t.db.update(projects).set({ driveParentFolderId: null }).where(eq(projects.id, otherProjectId));
  });

  it("il modello delle sottocartelle nasce vuoto e tiene al più 20 nomi", async () => {
    const [p] = await t.db.select().from(projects).where(eq(projects.id, projectId));
    expect(p!.driveSubfolderTemplate).toEqual([]);
    expect(p!.driveParentFolderId).toBeNull();
    await t.db.update(projects).set({ driveSubfolderTemplate: Array.from({ length: 20 }, (_, i) => `C${i}`) }).where(eq(projects.id, projectId));
    await expectSqlState(t.db.update(projects).set({ driveSubfolderTemplate: Array.from({ length: 21 }, (_, i) => `C${i}`) }).where(eq(projects.id, projectId)), "23514");
  });
});

describe("migrazione 0275: la creazione idempotente", () => {
  const creation = (milestoneId: string, over: Partial<typeof driveFolderCreations.$inferInsert> = {}) =>
    t.db.insert(driveFolderCreations).values({ projectId, milestoneId, via: "button", idempotencyKey: randomUUID(), ...over });

  it("una sola in corso per traguardo; finita, se ne può aprire un'altra", async () => {
    const m = await milestone();
    const [first] = await creation(m).returning();
    await expectSqlState(creation(m), "23505");
    await t.db.update(driveFolderCreations).set({ status: "failed", error: "parent_unreachable" }).where(eq(driveFolderCreations.id, first!.id));
    await creation(m);
  });

  it("la chiave è unica, e `via` e `status` sono chiusi", async () => {
    const key = randomUUID();
    await creation(await milestone(), { idempotencyKey: key });
    await expectSqlState(creation(await milestone(), { idempotencyKey: key }), "23505");
    await expectSqlState(t.db.execute(sql`insert into drive_folder_creations (project_id, milestone_id, via, idempotency_key) values (${projectId}, ${await milestone()}, 'mail', ${randomUUID()})`), "23514");
    await expectSqlState(t.db.execute(sql`insert into drive_folder_creations (project_id, milestone_id, via, idempotency_key, status) values (${projectId}, ${await milestone()}, 'api', ${randomUUID()}, 'lost')`), "23514");
  });

  it("un traguardo di un altro progetto è rifiutato; eliminare il traguardo porta via le sue creazioni", async () => {
    await expectSqlState(creation(await milestone(otherProjectId)), "23503");
    const m = await milestone();
    await creation(m);
    await t.db.delete(milestones).where(eq(milestones.id, m));
    expect(await t.db.select().from(driveFolderCreations).where(eq(driveFolderCreations.milestoneId, m))).toEqual([]);
  });

  it("i file hanno la sottocartella, null di default", async () => {
    const r = await t.db.execute(sql`select column_name, is_nullable from information_schema.columns where table_name = 'drive_files' and column_name = 'google_subfolder_name'`);
    const rows = ((r as unknown as { rows?: unknown[] }).rows ?? (r as unknown as unknown[])) as { is_nullable: string }[];
    expect(rows).toEqual([{ column_name: "google_subfolder_name", is_nullable: "YES" }]);
  });

  it("l'effetto `drive_folder_create` esiste", async () => {
    const r = await t.db.execute(sql`select 'drive_folder_create'::automation_effect_kind as k`);
    expect((r as unknown as { rows: { k: string }[] }).rows?.[0]?.k ?? (r as unknown as { k: string }[])[0]?.k).toBe("drive_folder_create");
  });
});
