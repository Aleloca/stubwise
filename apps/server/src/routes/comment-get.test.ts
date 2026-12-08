import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { taskViewSchema } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { addMember, seedUsers, type SeededUsers } from "../test/fixtures.js";

// `GET /api/tickets/:ticketId/comments/:commentId` (fetta 3 di «API pubbliche»): il commento singolo, la resa di `comment.*`.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let p: string;
beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: p } = await seedRepository(t.db));
  await addMember(app, p, seeded.memberId, "project_lead");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

const newTask = async () => taskViewSchema.parse((await app.inject({ method: "POST", url: "/api/tasks", headers: { cookie: seeded.memberCookie }, payload: { projectId: p, title: "Con commenti", type: "bug" } })).json());
const comment = async (ticketId: string, body: string) => {
  const res = await app.inject({ method: "POST", url: `/api/tickets/${ticketId}/comments`, headers: { cookie: seeded.memberCookie }, payload: { body } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; body: string };
};

describe("il commento singolo", () => {
  it("risponde col commento, nella stessa forma dell'elenco", async () => {
    const task = await newTask();
    const c = await comment(task.id, "Ciao");
    const one = await app.inject({ method: "GET", url: `/api/tickets/${task.id}/comments/${c.id}`, headers: { cookie: seeded.memberCookie } });
    expect(one.statusCode, one.body).toBe(200);
    const list = (await app.inject({ method: "GET", url: `/api/tickets/${task.id}/comments`, headers: { cookie: seeded.memberCookie } })).json() as { id: string }[];
    expect(one.json()).toEqual(list.find((x) => x.id === c.id));
  });

  it("un commento di un altro ticket: 404", async () => {
    const first = await newTask();
    const second = await newTask();
    const c = await comment(first.id, "Di un altro");
    const res = await app.inject({ method: "GET", url: `/api/tickets/${second.id}/comments/${c.id}`, headers: { cookie: seeded.memberCookie } });
    expect(res.statusCode).toBe(404);
  });
});
