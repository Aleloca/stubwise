import { randomBytes } from "node:crypto";
import { driveFolders, projectClients, projectStatuses, projectTaskTypes, tickets } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import {
  isoWeekToMonday,
  mondayToIsoWeek,
  taskInPeriod,
  taskListResponseSchema,
  type FieldPeriod,
  type RelativePeriod,
} from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { serverToday } from "../services/task-view.js";
import { seedUsers, type SeededUsers } from "../test/fixtures.js";

/**
 * Parità dei periodi (integrazione area 2, fetta 3): la query SQL di
 * `/api/tasks` dà le stesse task di `taskInPeriod` di `@stubwise/shared` —
 * la regola che usa `matches` del finto — applicato alle viste che il server
 * stesso restituisce, per ogni campo e ogni periodo del prototipo. Le date
 * stanno attorno ai bordi (oggi, −6/−7, −29/−30, inizio e fine mese, la
 * settimana prossima), relative all'oggi vero del server.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
const PRESETS: RelativePeriod[] = ["last7", "last30", "thisWeek", "nextWeek", "thisMonth", "lastMonth"];

let testDb: TestDb;
let app: FastifyInstance;
let users: SeededUsers;
let projectId: string;
let today: string;

const DAY_MS = 86_400_000;
const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({ db: testDb.db, sessionSecret: SESSION_SECRET, encryptionKey: randomBytes(32).toString("base64") });
  users = await seedUsers(app);
  ({ projectId } = await seedRepository(testDb.db));
  today = serverToday();
  const [y, m] = today.split("-").map(Number) as [number, number];
  const firstOfMonth = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastOfLastMonth = shift(firstOfMonth, -1);
  const firstOfLastMonth = `${lastOfLastMonth.slice(0, 7)}-01`;
  const monday = isoWeekToMonday(mondayToIsoWeek(shift(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() || 7) - 1))));
  const days = [
    today,
    shift(today, -6),
    shift(today, -7),
    shift(today, -29),
    shift(today, -30),
    firstOfMonth,
    lastOfLastMonth,
    firstOfLastMonth,
    shift(firstOfLastMonth, -1),
    shift(monday, 7),
    shift(monday, 13),
    shift(monday, 14),
    shift(monday, -1),
  ];
  const [closed] = await testDb.db
    .select({ id: projectStatuses.id })
    .from(projectStatuses)
    .where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.name, "Done")));
  let number = 0;
  for (const day of days) {
    const plannedMonday = isoWeekToMonday(mondayToIsoWeek(shift(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() || 7) - 1))));
    for (const isClosed of [false, true]) {
      number += 1;
      const [row] = await testDb.db
        .insert(tickets)
        .values({
          projectId,
          number,
          title: `P${number}`,
          type: "bug",
          priority: "medium",
          source: "manual",
          createdAt: new Date(`${day}T12:00:00Z`),
          dueDate: day,
          plannedWeek: plannedMonday,
          ...(isClosed ? { statusId: closed!.id } : {}),
        })
        .returning({ id: tickets.id });
      // La chiusura la data il trigger con now(): qui si fissa il giorno.
      if (isClosed) await testDb.db.update(tickets).set({ closedAt: new Date(`${day}T12:00:00Z`) }).where(eq(tickets.id, row!.id));
    }
  }
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function listIds(query: string) {
  const res = await app.inject({
    method: "GET",
    url: `/api/tasks?projectIds=${projectId}${query}`,
    headers: { cookie: users.adminCookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  return taskListResponseSchema.parse(res.json()).items;
}

describe("parità dei periodi: /api/tasks ↔ taskInPeriod", () => {
  it("ogni campo, ogni periodo relativo e uno assoluto danno le stesse task", async () => {
    const all = await listIds("");
    expect(all.length).toBe(26);
    const periods: FieldPeriod[] = [];
    for (const field of ["created", "closed", "due", "plannedWeek"] as const) {
      for (const preset of PRESETS) periods.push({ field, kind: "relative", preset });
      periods.push({ field, kind: "absolute", from: shift(today, -10), to: shift(today, 3) });
    }
    for (const period of periods) {
      const query =
        period.kind === "relative"
          ? `&periodField=${period.field}&periodPreset=${period.preset}`
          : `&periodField=${period.field}&periodFrom=${period.from}&periodTo=${period.to}`;
      const fromServer = (await listIds(query)).map((t) => t.id).sort();
      const fromRule = all.filter((t) => taskInPeriod(t, period, today)).map((t) => t.id).sort();
      expect(fromServer, JSON.stringify(period)).toEqual(fromRule);
    }
  });
});

// Il cliente di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026):
// il filtro della query dà le stesse task della regola sulle viste
// (`client?.id`, `none` = senza cliente), e un filtro salvato col criterio
// `clientIds` lo tiene e dà lo stesso insieme.
describe("parità del filtro per cliente", () => {
  it("`clientIds` (un cliente, `none`, entrambi) ↔ la regola sulle viste, e col filtro salvato", async () => {
    const mkClient = async (name: string, archived = false) => {
      const [folder] = await testDb.db.insert(driveFolders).values({ projectId, name }).returning();
      const [c] = await testDb.db
        .insert(projectClients)
        .values({ projectId, name, rootFolderId: folder!.id, ...(archived ? { archivedAt: new Date() } : {}) })
        .returning();
      return c!.id;
    };
    const acme = await mkClient("Acme");
    const old = await mkClient("Vecchio", true);
    const all0 = await listIds("");
    // Un terzo ad Acme, un terzo al cliente archiviato, il resto senza.
    for (const [i, t] of all0.entries()) {
      const clientId = i % 3 === 0 ? acme : i % 3 === 1 ? old : null;
      await testDb.db.update(tickets).set({ clientId }).where(eq(tickets.id, t.id));
    }
    const all = await listIds("");
    const rule = (ids: string[]) => (t: (typeof all)[number]) => (t.client ? ids.includes(t.client.id) : ids.includes("none"));
    for (const ids of [[acme], ["none"], [acme, "none"], [old]]) {
      const fromServer = (await listIds(`&clientIds=${ids.join(",")}`)).map((t) => t.id).sort();
      const fromRule = all.filter(rule(ids)).map((t) => t.id).sort();
      expect(fromServer.length, ids.join(",")).toBeGreaterThan(0);
      expect(fromServer, ids.join(",")).toEqual(fromRule);
    }
    expect(all.find((t) => t.client?.id === old)!.client).toMatchObject({ archived: true });

    const saved = await app.inject({
      method: "POST",
      url: "/api/filters",
      headers: { cookie: users.adminCookie },
      payload: { name: "Per cliente", visibility: "private", criteria: { projectIds: [projectId], clientIds: [acme, "none"] }, view: "list", groupBy: "none" },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const filter = saved.json() as { id: string; criteria: { clientIds?: string[] } };
    expect(filter.criteria.clientIds).toEqual([acme, "none"]);
    const withSaved = (await listIds(`&clientIds=${acme},none&savedFilterId=${filter.id}`)).map((t) => t.id).sort();
    expect(withSaved).toEqual(all.filter(rule([acme, "none"])).map((t) => t.id).sort());
  });
});

// Il ruolo dell'azienda (Sviluppo prodotti, fetta 3, D6): `clientRoles` dà le task la cui azienda
// ha ALMENO uno dei ruoli, come la regola sulle viste (`client.roles`); in un
// filtro salvato entra anche un fornitore aggiunto DOPO il salvataggio.
describe("parità del filtro per ruolo dell'azienda", () => {
  it("`clientRoles` ↔ la regola sulle viste; un fornitore nuovo entra nel filtro salvato", async () => {
    const mk = async (name: string, roles: ("client" | "supplier" | "partner")[], archived = false) => {
      const [folder] = await testDb.db.insert(driveFolders).values({ projectId, name: `${name} ${Math.random()}` }).returning();
      const [c] = await testDb.db
        .insert(projectClients)
        .values({ projectId, name: `${name} ${Math.random()}`, roles, rootFolderId: folder!.id, ...(archived ? { archivedAt: new Date() } : {}) })
        .returning();
      return c!.id;
    };
    const client = await mk("Cliente", ["client"]);
    const supplier = await mk("Fornitore", ["supplier"]);
    const both = await mk("Entrambi", ["client", "partner"]);
    const oldSupplier = await mk("Fornitore archiviato", ["supplier"], true);
    const all0 = await listIds("");
    const pick = [client, supplier, both, oldSupplier, null];
    for (const [i, t] of all0.entries()) await testDb.db.update(tickets).set({ clientId: pick[i % pick.length] }).where(eq(tickets.id, t.id));
    const all = await listIds("");
    const rule = (roles: string[]) => (t: (typeof all)[number]) => (t.client?.roles ?? []).some((r) => roles.includes(r));
    for (const roles of [["client"], ["supplier"], ["partner"], ["supplier", "partner"]]) {
      const fromServer = (await listIds(`&clientRoles=${roles.join(",")}`)).map((t) => t.id).sort();
      expect(fromServer.length, roles.join(",")).toBeGreaterThan(0);
      expect(fromServer, roles.join(",")).toEqual(all.filter(rule(roles)).map((t) => t.id).sort());
    }
    // In AND con `clientIds`.
    expect((await listIds(`&clientRoles=supplier&clientIds=${client}`)).length).toBe(0);

    const saved = await app.inject({
      method: "POST",
      url: "/api/filters",
      headers: { cookie: users.adminCookie },
      payload: { name: "Fornitori", visibility: "private", criteria: { projectIds: [projectId], clientRoles: ["supplier"] }, view: "list", groupBy: "none" },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const filter = saved.json() as { id: string; criteria: { clientRoles?: string[] } };
    expect(filter.criteria.clientRoles).toEqual(["supplier"]);
    // Un fornitore aggiunto DOPO: le sue task entrano.
    const later = await mk("Fornitore nuovo", ["supplier"]);
    await testDb.db.update(tickets).set({ clientId: later }).where(eq(tickets.id, all0[0]!.id));
    const withSaved = (await listIds(`&clientRoles=supplier&savedFilterId=${filter.id}`)).map((t) => t.id);
    expect(withSaved).toContain(all0[0]!.id);
  });
});

// Il tipo base e il tipo di task del progetto (Sviluppo prodotti, fetta 1a, review della #215):
// lo stesso chip, in OR. La query dà le stesse task della regola di `matches`
// del finto (`types` sul tipo mostrato, OPPURE `taskTypeIds` sul tipo di
// progetto, `none` = senza), anche da un filtro salvato.
describe("parità del filtro per tipo (Sviluppo prodotti, fetta 1a)", () => {
  it("`types` e `taskTypeIds` insieme valgono in OR ↔ la regola sulle viste, e col filtro salvato", async () => {
    const [budget] = await testDb.db.insert(projectTaskTypes).values({ projectId, name: "Budget", position: 1 }).returning();
    const all0 = await listIds("");
    // Un quarto bug, un quarto feature, metà attività (metà di queste col tipo Budget).
    for (const [i, t] of all0.entries()) {
      const type = i % 4 === 0 ? "bug" : i % 4 === 1 ? "feature" : "task";
      await testDb.db.update(tickets).set({ type, taskTypeId: type === "task" && i % 2 === 0 ? budget!.id : null }).where(eq(tickets.id, t.id));
    }
    const all = await listIds("");
    // `none` = un'attività senza tipo di progetto (review della #215), non anche bug e feature.
    const rule = (types: string[], ids: string[]) => (t: (typeof all)[number]) =>
      types.includes(t.type) || (t.taskType ? ids.includes(t.taskType.id) : t.type === "activity" && ids.includes("none"));
    const cases: [string[], string[]][] = [
      [["bug"], [budget!.id]],
      [["bug"], ["none"]],
      [["feature", "activity"], [budget!.id]],
      [[], [budget!.id]],
      [["bug"], []],
      [[], ["none"]],
    ];
    for (const [types, ids] of cases) {
      const q = `${types.length ? `&types=${types.join(",")}` : ""}${ids.length ? `&taskTypeIds=${ids.join(",")}` : ""}`;
      const fromServer = (await listIds(q)).map((t) => t.id).sort();
      const fromRule = all.filter(rule(types, ids)).map((t) => t.id).sort();
      expect(fromServer.length, q).toBeGreaterThan(0);
      expect(fromServer, q).toEqual(fromRule);
    }
    // In OR, non in AND: «bug» più «Budget» non è vuoto e li prende entrambi.
    const both = await listIds(`&types=bug&taskTypeIds=${budget!.id}`);
    expect(both.some((t) => t.type === "bug") && both.some((t) => t.taskType?.id === budget!.id)).toBe(true);
    // `none` da solo: nessun bug né feature; con `types=bug`: i bug più le attività senza tipo.
    const none = await listIds("&taskTypeIds=none");
    expect(none.every((t) => t.type === "activity" && t.taskType === null)).toBe(true);
    const bugOrNone = await listIds("&types=bug&taskTypeIds=none");
    expect(new Set(bugOrNone.map((t) => (t.type === "bug" ? "bug" : t.taskType === null && t.type === "activity" ? "none" : "other")))).toEqual(new Set(["bug", "none"]));

    const saved = await app.inject({
      method: "POST",
      url: "/api/filters",
      headers: { cookie: users.adminCookie },
      payload: { name: "Per tipo", visibility: "private", criteria: { projectIds: [projectId], types: ["bug"], taskTypeIds: [budget!.id] }, view: "list", groupBy: "taskType" },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const filter = saved.json() as { id: string };
    const withSaved = (await listIds(`&types=bug&taskTypeIds=${budget!.id}&savedFilterId=${filter.id}`)).map((t) => t.id).sort();
    expect(withSaved).toEqual(all.filter(rule(["bug"], [budget!.id])).map((t) => t.id).sort());
  });
});
