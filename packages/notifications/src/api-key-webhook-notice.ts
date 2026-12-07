import { apiKeyWebhooks, apiKeys, type Db } from "@stubwise/db";
import { eq } from "drizzle-orm";
import { publishNotification } from "./publish.js";

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Fetta 3 di «API pubbliche» (0261): la card «webhook spento» dopo 24 ore di
 * errori, a UNA persona (`account_owner`): chi ha configurato il webhook (o,
 * se non c'è più, chi ha creato la chiave: lo sceglie chi chiama). Nel jsonb i
 * nomi di allora e l'HOST, mai l'URL intero (il percorso o la query possono
 * portare un token). Non fa mai fallire chi la chiama.
 */
export async function publishWebhookDisabled(db: DbOrTx, input: { webhookId: string; recipientUserId: string }): Promise<{ published: number }> {
  const [row] = await db
    .select({ webhookName: apiKeyWebhooks.name, url: apiKeyWebhooks.url, keyId: apiKeys.id, keyName: apiKeys.name })
    .from(apiKeyWebhooks)
    .innerJoin(apiKeys, eq(apiKeys.id, apiKeyWebhooks.apiKeyId))
    .where(eq(apiKeyWebhooks.id, input.webhookId));
  if (!row) return { published: 0 };
  let host = "";
  try {
    host = new URL(row.url).host;
  } catch {
    host = "";
  }
  const result = await publishNotification(
    db,
    { kind: "api_key.webhook_disabled", keyId: row.keyId, keyName: row.keyName, webhookId: input.webhookId, webhookName: row.webhookName, host, reason: "failures" },
    { accountUserId: input.recipientUserId },
  );
  return { published: result.published };
}
