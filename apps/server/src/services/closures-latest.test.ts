import { closures, tickets } from "@stubwise/db";
import { seedEmailMessage, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { latestAppliedClosures } from "./closures.js";

/**
 * «Accedi con Stubwise» (review della #226, terza verifica): `latestAppliedClosures`
 * è raggiungibile dal token di un'app (la vista della task, le richieste, la
 * storia), mentre le rotte delle chiusure gli sono negate perché portano la
 * mail fonte. Qui si fissano le chiavi che restituisce: id, fonte, auto e data,
 * MAI un campo della mail. Un campo nuovo fa fallire il test, e va deciso.
 */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

describe("latestAppliedClosures", () => {
  it("restituisce ESATTAMENTE id, fonte, auto e data, anche per una chiusura nata da una mail", async () => {
    const { projectId } = await seedRepository(t.db);
    const [task] = await t.db.insert(tickets).values({ projectId, number: 1, title: "Task", type: "task", priority: "medium", source: "manual" }).returning();
    const mail = await seedEmailMessage(t.db, { subject: "Oggetto privato" });
    await t.db.insert(closures).values({ projectId, targetKind: "task", targetId: task!.id, source: "email", sourceRef: mail.messageId, state: "applied", decidedAt: new Date() });
    const latest = (await latestAppliedClosures(t.db, "task", [task!.id])).get(task!.id);
    expect(latest).toBeDefined();
    expect(Object.keys(latest!).sort()).toEqual(["auto", "closedAt", "id", "source"]);
    expect(JSON.stringify(latest)).not.toContain("Oggetto privato");
  });
});
