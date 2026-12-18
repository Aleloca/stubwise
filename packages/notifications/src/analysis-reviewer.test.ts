import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectMembers, projectTaskTypes, roles, users, type Db } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { reviewerFor } from "./analysis-reviewer.js";

/**
 * Chi rivede un'analisi di Claude (sviluppo prodotti, fetta 4b, P1): la
 * persona del tipo, il primo del ruolo (per nome, poi per id), chi ha
 * assegnato; una persona disattivata o uscita dal progetto vale come «manca».
 */
let t: TestDb;
let db: Db;
let projectId: string;

beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
  ({ projectId } = await seedRepository(db));
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

async function person(name: string, opts: { preset?: string; deactivated?: boolean } = {}): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${name.toLowerCase().replace(/\s/g, "")}-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: "x",
      role: "member",
      displayName: name,
      ...(opts.deactivated ? { deactivatedAt: new Date() } : {}),
    })
    .returning({ id: users.id });
  if (opts.preset) {
    const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, opts.preset));
    await db.insert(projectMembers).values({ userId: u!.id, projectId, roleId: role!.id });
  }
  return u!.id;
}
async function type(reviewer: { userId?: string; role?: string } = {}): Promise<string> {
  const [row] = await db
    .insert(projectTaskTypes)
    .values({ projectId, name: `Analisi ${randomUUID().slice(0, 6)}`, position: 1, claudeWork: "analysis", reviewerUserId: reviewer.userId ?? null, reviewerRole: reviewer.role ?? null })
    .returning({ id: projectTaskTypes.id });
  return row!.id;
}

describe("reviewerFor (fetta 4b)", () => {
  it("la persona del tipo, se c'è ancora", async () => {
    const owner = await person("Owner", { preset: "developer" });
    const assigner = await person("Assegna", { preset: "developer" });
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ userId: owner }), requestedByUserId: assigner })).toBe(owner);
  });

  it("una persona disattivata, o fuori dal progetto, vale come «manca»: va a chi ha assegnato", async () => {
    const gone = await person("Uscita", { preset: "developer", deactivated: true });
    const outside = await person("Fuori");
    const assigner = await person("Assegna due", { preset: "developer" });
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ userId: gone }), requestedByUserId: assigner })).toBe(assigner);
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ userId: outside }), requestedByUserId: assigner })).toBe(assigner);
  });

  it("un ruolo: il primo per nome, a parità di nome per id; mai Claude né un disattivato", async () => {
    // Un ruolo nuovo, solo per questo test: i preset hanno già membri dagli altri.
    // Un ruolo che può confermare (B1: `tickets.edit`).
    const [role] = await db.insert(roles).values({ name: `Rivede ${randomUUID().slice(0, 4)}`, scope: "project", permissions: ["tickets.view_all", "tickets.edit"] }).returning({ id: roles.id });
    const add = async (name: string, opts: { deactivated?: boolean } = {}) => {
      const id = await person(name, opts);
      await db.insert(projectMembers).values({ userId: id, projectId, roleId: role!.id });
      return id;
    };
    await add("Aaron", { deactivated: true });
    // Claude (l'utente di sistema, uno per istanza) col nome che verrebbe per primo: non conta mai.
    const [claude] = await db.select({ id: users.id }).from(users).where(eq(users.isAgent, true));
    await db.update(users).set({ displayName: "Aaaa Claude" }).where(eq(users.id, claude!.id));
    await db.insert(projectMembers).values({ userId: claude!.id, projectId, roleId: role!.id });
    const b1 = await add("Bruna");
    const b2 = await add("Bruna");
    await add("Carlo");
    const first = [b1, b2].sort()[0];
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ role: role!.id }), requestedByUserId: null })).toBe(first);
  });

  it("un ruolo senza nessuno, e nessuno che ha assegnato: null; senza tipo va a chi ha assegnato", async () => {
    const [role] = await db.insert(roles).values({ name: `Vuoto ${randomUUID().slice(0, 4)}`, scope: "project", permissions: [] }).returning({ id: roles.id });
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ role: role!.id }), requestedByUserId: null })).toBeNull();
    const assigner = await person("Assegna tre", { preset: "developer" });
    expect(await reviewerFor(db, { projectId, taskTypeId: null, requestedByUserId: assigner })).toBe(assigner);
    const gone = await person("Assegna uscito", { preset: "developer", deactivated: true });
    expect(await reviewerFor(db, { projectId, taskTypeId: null, requestedByUserId: gone })).toBeNull();
  });

  it("il tipo di un altro progetto non conta", async () => {
    const { projectId: other } = await seedRepository(db);
    const owner = await person("Altrove", { preset: "developer" });
    const [row] = await db.insert(projectTaskTypes).values({ projectId: other, name: "X", position: 1, reviewerUserId: owner }).returning({ id: projectTaskTypes.id });
    expect(await reviewerFor(db, { projectId, taskTypeId: row!.id, requestedByUserId: null })).toBeNull();
  });
});

describe("reviewerFor: chi rivede deve poter confermare (review della 4b, B1)", () => {
  it("una persona Viewer (senza tickets.edit) vale come «manca»; un ruolo senza tickets.edit non dà nessuno", async () => {
    const viewer = await person("Solo lettura", { preset: "viewer" });
    const assigner = await person("Assegna B1", { preset: "developer" });
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ userId: viewer }), requestedByUserId: assigner })).toBe(assigner);
    expect(await reviewerFor(db, { projectId, taskTypeId: await type({ role: "viewer" }), requestedByUserId: null })).toBeNull();
  });

  it("chi ha assegnato senza tickets.edit non è il ripiego: nessuno", async () => {
    const viewer = await person("Assegna senza modifica", { preset: "viewer" });
    expect(await reviewerFor(db, { projectId, taskTypeId: null, requestedByUserId: viewer })).toBeNull();
  });
});
