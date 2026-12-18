import { generateKeyPairSync, randomUUID } from "node:crypto";
import {
  automationEffects,
  automationRunLog,
  automationRuns,
  automations,
  automationVersions,
  changeLog,
  driveFolderLinks,
  encrypt,
  instanceSettings,
  milestones,
  projectMembers,
  projects,
  roles,
  tickets,
  users,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { resetServiceAccountTokenCache } from "@stubwise/notifications";
import type { AutomationFlow, Step } from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executeEffect, type EffectEnv } from "./effects.js";
import { executeDueRuns } from "./executor.js";

/**
 * Sviluppo prodotti, fetta 5, task 10: il passo «crea cartella Google»
 * nell'esecutore. La crea il service account dell'istanza con la stessa
 * funzione del bottone; il proprietario deve avere `drive.manage`; un passo
 * rifatto non ne crea una seconda; i dati `cartella.*` vanno ai passi dopo.
 */

const KEY = Buffer.alloc(32, 51);
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA = JSON.stringify({ type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM });
const PARENT = "1PaReNtFoLdErIdXyZ0123";

let creates: { name: string; parent: string; id: string }[] = [];
let googleCalls = 0;
const google: FetchImpl = async (input, init) => {
  googleCalls += 1;
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "at-sa", expires_in: 3600 });
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as { name: string; parents: string[] };
    const id = `g-${creates.length + 1}-${randomUUID().slice(0, 4)}`;
    creates.push({ name: body.name, parent: body.parents[0]!, id });
    return json({ id, name: body.name });
  }
  const last = decodeURIComponent(url.pathname.split("/").pop()!);
  if (last === "files") return json({ files: [] });
  return json({ id: last, name: "Prodotti", mimeType: "application/vnd.google-apps.folder", driveId: "d1", capabilities: { canAddChildren: true } });
};

let t: TestDb;
let projectId: string;
let code: string;
let ownerId: string;
let seq = 1;

beforeAll(async () => {
  t = await startTestDb();
  const values = { googleSaKeyEncrypted: encrypt(SA, KEY), googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() };
  await t.db.insert(instanceSettings).values({ id: 1, ...values }).onConflictDoUpdate({ target: instanceSettings.id, set: values });
}, 120_000);
beforeEach(async () => {
  creates = [];
  googleCalls = 0;
  resetServiceAccountTokenCache();
  ({ projectId } = await seedRepository(t.db));
  code = `W${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  await t.db.update(projects).set({ code, driveParentFolderId: `${PARENT}${randomUUID().slice(0, 8)}`, driveParentFolderName: "Prodotti", driveSubfolderTemplate: ["Analisi"] }).where(eq(projects.id, projectId));
  ownerId = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member", displayName: "Olga" }).returning())[0]!.id;
  await member(ownerId, "project_lead");
});
afterAll(async () => {
  await t?.stop();
});

async function member(userId: string, preset: string) {
  await t.db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, preset));
  await t.db.insert(projectMembers).values({ projectId, userId, roleId: role!.id });
}

const auto = { mode: "auto" } as const;
const folder: Step = { id: "cf", kind: "createDriveFolder", milestoneKey: "traguardo.id", approval: auto };
const taskWithLink: Step = { id: "ct", kind: "createTask", title: "Documenti in {{cartella.nome}}", description: "{{cartella.url}}", assignee: null, dueInDays: null, project: { mode: "own" }, milestoneRef: null, approval: auto } as Step;

async function runOf(steps: Step[], milestone: { id: string; name: string }) {
  const n = seq++;
  const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "milestone_created" }, steps, titleTemplate: "Traguardo" };
  const [a] = await t.db.insert(automations).values({ code: `${code}-A${n}`, seq: n, name: `Auto ${n}`, projectId, ownerId, status: "active", activeSince: new Date() }).returning();
  await t.db.insert(automationVersions).values({ automationId: a!.id, n: 1, flow, publishedAt: new Date(), publishedBy: ownerId });
  const [run] = await t.db
    .insert(automationRuns)
    .values({ automationId: a!.id, n: 1, version: 1, title: "Run", origin: "stubwise", event: { traguardo: { id: milestone.id, nome: milestone.name } }, projectIds: [projectId] })
    .returning();
  return { automation: a!, run: run! };
}
const milestone = async (name = `Lancio ${seq++}`) => (await t.db.insert(milestones).values({ projectId, name }).returning())[0]!;
const reload = async (id: string) => {
  const run = (await t.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
  return { ...run, log: await t.db.select().from(automationRunLog).where(eq(automationRunLog.runId, id)) };
};
const execute = () => executeDueRuns({ db: t.db, encryptionKey: KEY, googleFetch: google });

describe("«crea cartella Google» nell'esecutore", () => {
  it("crea la cartella col service account, il dato `cartella.*` va al passo dopo, il registro ha il proprietario «da un'automazione»", async () => {
    const m = await milestone("Lancio primavera");
    const { run } = await runOf([folder, taskWithLink], m);
    await execute();
    const after = await reload(run.id);
    expect(after.status).toBe("done");
    expect(creates.map((c) => c.name)).toEqual(["Lancio primavera", "Analisi"]);
    const [link] = await t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.milestoneId, m.id));
    expect(link).toMatchObject({ viaServiceAccount: true, accountId: null, linkedBy: ownerId });
    const [task] = await t.db.select().from(tickets).where(and(eq(tickets.projectId, projectId), eq(tickets.title, "Documenti in Lancio primavera")));
    expect(task!.body).toBe(`https://drive.google.com/drive/folders/${link!.googleFolderId}`);
    const [entry] = await t.db.select().from(changeLog).where(and(eq(changeLog.projectId, projectId), eq(changeLog.type, "drive.folder_created")));
    expect(entry).toMatchObject({ actorUserId: ownerId, actorKind: "user", subjectId: link!.id });
    expect(entry!.data).toMatchObject({ params: { via: "automation", milestone: "Lancio primavera" } });
    expect(await t.db.select().from(automationEffects).where(and(eq(automationEffects.runId, run.id), eq(automationEffects.kind, "drive_folder_create")))).toHaveLength(1);
  });

  it("un passo rifatto ridà la stessa cartella, senza toccare Google", async () => {
    const m = await milestone();
    const { automation, run } = await runOf([folder], m);
    const env: EffectEnv = { db: t.db, runId: run.id, runNumber: 1, automation, now: new Date().toISOString(), drive: { encryptionKey: KEY, fetchImpl: google } };
    const eff = { kind: "createDriveFolder" as const, stepId: "cf", path: "0", args: { milestoneId: m.id } };
    const first = await executeEffect(eff, env);
    // La scorciatoia di `automation_effects` (review della #228, 9 e verifica, 5): con il traguardo
    // SLEGATO dopo la prima esecuzione, senza la scorciatoia il passo rifarebbe il percorso con Google.
    await t.db.update(driveFolderLinks).set({ milestoneId: null }).where(eq(driveFolderLinks.milestoneId, m.id));
    googleCalls = 0;
    const again = await executeEffect(eff, env);
    expect(googleCalls).toBe(0);
    expect("input" in again && again.input).toMatchObject({ ok: true, fields: "input" in first && first.input.kind === "effect_result" ? first.input.fields : {} });
  });

  it("un traguardo che ha già la cartella: il passo riesce ed espone quella (S5)", async () => {
    const m = await milestone("Brief");
    await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: "manual-1", name: "Brief a mano", milestoneId: m.id });
    const { run } = await runOf([folder, taskWithLink], m);
    await execute();
    expect((await reload(run.id)).status).toBe("done");
    expect(creates).toEqual([]);
    expect((await t.db.select().from(tickets).where(and(eq(tickets.projectId, projectId), eq(tickets.title, "Documenti in Brief a mano"))))).toHaveLength(1);
  });

  it("il proprietario senza `drive.manage`: il passo fallisce col motivo, niente su Google", async () => {
    await member(ownerId, "developer");
    const m = await milestone();
    const { run } = await runOf([folder], m);
    await execute();
    const after = await reload(run.id);
    expect(after.status).toBe("failed");
    expect(JSON.stringify(after.log)).toContain("driveManageLost");
    expect(creates).toEqual([]);
  });

  it("senza madre: il passo fallisce col motivo (D9)", async () => {
    await t.db.update(projects).set({ driveParentFolderId: null }).where(eq(projects.id, projectId));
    const m = await milestone();
    const { run } = await runOf([folder], m);
    await execute();
    const after = await reload(run.id);
    expect(after.status).toBe("failed");
    expect(JSON.stringify(after.log)).toContain("parent_not_set");
  });

  it("un worker senza la chiave d'istanza non esegue il passo", async () => {
    const m = await milestone();
    const { run } = await runOf([folder], m);
    await executeDueRuns({ db: t.db, googleFetch: google });
    expect(JSON.stringify((await reload(run.id)).log)).toContain("notAvailable");
    expect(creates).toEqual([]);
  });

  it("un traguardo che non è un uuid (vuoto, o un testo di Claude): il passo fallisce col motivo, mai `internal_error` (review della #228, 3)", async () => {
    const m = await milestone();
    const { automation, run } = await runOf([folder], m);
    const env: EffectEnv = { db: t.db, runId: run.id, runNumber: 1, automation, now: new Date().toISOString(), drive: { encryptionKey: KEY, fetchImpl: google } };
    for (const milestoneId of ["", "il traguardo di primavera"]) {
      const out = await executeEffect({ kind: "createDriveFolder", stepId: "cf", path: `x${milestoneId.length}`, args: { milestoneId } }, env);
      expect(out).toMatchObject({ input: { ok: false, why: { code: "driveFolder", params: { error: "milestone_not_found" } } } });
    }
    expect(googleCalls).toBe(0);
  });
});

