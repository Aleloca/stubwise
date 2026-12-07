import { randomUUID } from "node:crypto";
import { apiKeyWebhooks, notifications, users, type Db } from "@stubwise/db";
import { seedKeyWebhook, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishWebhookDisabled } from "./api-key-webhook-notice.js";
import { formatNotificationText, type NotificationEvent } from "./format.js";

// Fetta 3 di «API pubbliche» (0261): la card «webhook spento».

let t: TestDb;
let db: Db;
beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const person = async (name: string) =>
  (await db.insert(users).values({ email: `${name}-${randomUUID().slice(0, 6)}@acme.test`, passwordHash: "x", role: "member", displayName: name }).returning())[0]!.id;

describe("publishWebhookDisabled", () => {
  it("la card va SOLO a chi è indicato, anche con altri utenti nell'istanza", async () => {
    const owner = await person("Olga");
    await person("Altro");
    const hook = await seedKeyWebhook(db, { events: ["task.created"] });
    expect(await publishWebhookDisabled(db, { webhookId: hook.webhookId, recipientUserId: owner })).toEqual({ published: 1 });
    const rows = await db.select({ userId: notifications.userId }).from(notifications).where(eq(notifications.kind, "api_key.webhook_disabled"));
    expect(rows.map((r) => r.userId)).toEqual([owner]);
  });

  it("il testo nomina chiave, webhook e host, mai l'URL intero", async () => {
    const owner = await person("Pia");
    const hook = await seedKeyWebhook(db, { events: ["task.created"] });
    await db.update(apiKeyWebhooks).set({ name: "Aggiornamenti", url: "https://hooks.acme.example/in/SEGRETO-NEL-PERCORSO?token=abc" }).where(eq(apiKeyWebhooks.id, hook.webhookId));
    await publishWebhookDisabled(db, { webhookId: hook.webhookId, recipientUserId: owner });
    const [row] = await db.select({ event: notifications.event }).from(notifications).where(eq(notifications.userId, owner));
    const event = row!.event as unknown as NotificationEvent;
    expect(JSON.stringify(event)).not.toContain("SEGRETO");
    expect(JSON.stringify(event)).not.toContain("token=abc");
    for (const lang of ["it", "en"] as const) {
      const text = formatNotificationText(event, lang);
      expect(text).toContain("Chiave");
      expect(text).toContain("Aggiornamenti");
      expect(text).toContain("hooks.acme.example");
      expect(text).not.toContain("SEGRETO");
    }
  });
});
