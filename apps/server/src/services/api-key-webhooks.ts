import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { apiKeyProjects, apiKeys, apiKeyWebhookDeliveries, apiKeyWebhooks, encrypt, users, type Db } from "@stubwise/db";
import { checkPublicHttpsUrl, resolvePublicHost, type PublicHttpsDeps } from "@stubwise/notifications";
import {
  WEBHOOK_DELIVERY_RETENTION_DAYS,
  WEBHOOK_LIMIT_PER_KEY,
  type ApiKeyWebhookDelivery,
  type ApiKeyWebhookView,
  type ApiKeyWebhookWithSecret,
  type DataEventType,
} from "@stubwise/shared";
import type { SessionUser } from "../auth/session.js";
import { canManageApiKey } from "./api-keys.js";
import { recordChange } from "./change-log.js";
import { personName } from "./people.js";
import { RoleRuleError } from "./roles.js";

/**
 * I webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic 2026; invariante
 * `docs/invariants/api-webhooks.md`). Un webhook appartiene a una chiave e lo
 * gestisce SOLO chi gestisce la chiave su tutto il suo perimetro
 * (`canManageApiKey`): per gli altri, anche chi la vede in sola lettura, è 404
 * `not_found`. Il segreto (`whsec_…`) esce una volta, dalla creazione e dalla
 * rigenerazione; l'URL non entra nel registro (solo l'host).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = Pick<SessionUser, "id" | "email" | "instancePermissions"> & { apiKeyId?: string };
type WebhookRow = typeof apiKeyWebhooks.$inferSelect;
type DeliveryRow = typeof apiKeyWebhookDeliveries.$inferSelect;

/** L'id di progetto del ping: un ping non è di un progetto (l'involucro vuole un uuid). */
export const PING_PROJECT_ID = "00000000-0000-0000-0000-000000000000";

const notFound = () => new RoleRuleError(404, "not_found", "Not found");
const newSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;

/** La chiave è gestibile da chi agisce, altrimenti 404 (mai con una chiave: le chiavi non gestiscono chiavi). */
async function assertManageable(db: Db | Tx, actor: Actor, keyId: string): Promise<{ name: string; allProjects: boolean }> {
  if (actor.apiKeyId !== undefined || !(await canManageApiKey(db as Db, actor, keyId))) throw notFound();
  const [key] = await db.select({ name: apiKeys.name, allProjects: apiKeys.allProjects }).from(apiKeys).where(eq(apiKeys.id, keyId));
  if (!key) throw notFound();
  return key;
}

async function webhookOf(db: Db | Tx, keyId: string, webhookId: string, opts: { lock?: boolean } = {}): Promise<WebhookRow> {
  const q = db.select().from(apiKeyWebhooks).where(and(eq(apiKeyWebhooks.id, webhookId), eq(apiKeyWebhooks.apiKeyId, keyId)));
  const [row] = opts.lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  return row;
}

/**
 * Un URL che si può chiamare: `https` sulla 443, senza credenziali, un host
 * pubblico che RISOLVE su indirizzi pubblici. All'invio il DNS si rilegge
 * comunque (`postPublicHttps`): questo è il primo controllo, non l'unico.
 */
async function assertPublicUrl(url: string, httpsDeps: PublicHttpsDeps | undefined): Promise<string> {
  const check = checkPublicHttpsUrl(url);
  if (!check.ok) throw new RoleRuleError(400, check.reason === "address" ? "blocked_address" : "invalid_url", "The webhook URL must be a public https address on port 443");
  if (check.literal) return check.host;
  const resolved = await resolvePublicHost(check.host, httpsDeps);
  if (!resolved.ok) throw new RoleRuleError(400, resolved.error === "blocked_address" ? "blocked_address" : "invalid_url", "The webhook URL must resolve to a public address");
  return check.host;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

async function creatorsOf(db: Db | Tx, rows: WebhookRow[]): Promise<Map<string, { id: string; name: string }>> {
  const ids = [...new Set(rows.map((r) => r.createdByUserId).filter((x): x is string => x !== null))];
  if (ids.length === 0) return new Map();
  const people = await db.select({ id: users.id, email: users.email, displayName: users.displayName }).from(users).where(inArray(users.id, ids));
  return new Map(people.map((p) => [p.id, { id: p.id, name: personName(p) }]));
}

function toView(row: WebhookRow, creators: Map<string, { id: string; name: string }>): ApiKeyWebhookView {
  return {
    id: row.id,
    apiKeyId: row.apiKeyId,
    name: row.name,
    url: row.url,
    events: row.events as DataEventType[],
    enabled: row.enabled,
    disabledReason: row.disabledReason ?? null,
    consecutiveFailures: row.consecutiveFailures,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: row.lastFailureAt?.toISOString() ?? null,
    secretRotatedAt: row.secretRotatedAt.toISOString(),
    createdBy: row.createdByUserId ? (creators.get(row.createdByUserId) ?? null) : null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function viewOf(db: Db | Tx, row: WebhookRow): Promise<ApiKeyWebhookView> {
  return toView(row, await creatorsOf(db, [row]));
}

export function toDeliveryView(row: DeliveryRow): ApiKeyWebhookDelivery {
  return {
    id: row.id,
    eventId: row.eventId,
    eventType: row.eventType as DataEventType,
    projectId: row.projectId,
    status: row.status,
    skipReason: row.skipReason ?? null,
    attempts: row.attempts,
    nextAttemptAt: row.status === "pending" ? (row.nextAttemptAt?.toISOString() ?? null) : null,
    lastStatusCode: row.lastStatusCode ?? null,
    lastError: row.lastError ?? null,
    durationMs: row.durationMs ?? null,
    resendOf: row.resendOf ?? null,
    createdAt: row.createdAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
  };
}

/** La voce d'istanza e, per una chiave a elenco, una in ogni progetto del perimetro. Mai l'URL, solo l'host. */
async function recordWebhookChange(
  tx: Tx,
  actor: Actor,
  kind: "webhook_created" | "webhook_updated" | "webhook_deleted" | "webhook_secret_rotated",
  key: { id: string; name: string; allProjects: boolean },
  webhook: { id: string; name: string; url: string; events: readonly string[] },
): Promise<void> {
  const data = {
    object: { type: "api_key_webhook", id: webhook.id, label: webhook.name },
    params: { key: key.name, host: hostOf(webhook.url), events: [...webhook.events] },
  };
  await recordChange(tx, { type: `api_key.${kind}`, actor, projectId: null, data });
  if (key.allProjects) return;
  const projects = await tx.select({ id: apiKeyProjects.projectId }).from(apiKeyProjects).where(eq(apiKeyProjects.apiKeyId, key.id));
  for (const { id } of projects) await recordChange(tx, { type: `project.api_key_${kind}`, actor, projectId: id, data });
}

export async function listKeyWebhooks(db: Db, actor: Actor, keyId: string): Promise<ApiKeyWebhookView[]> {
  await assertManageable(db, actor, keyId);
  const rows = await db.select().from(apiKeyWebhooks).where(eq(apiKeyWebhooks.apiKeyId, keyId)).orderBy(apiKeyWebhooks.createdAt);
  const creators = await creatorsOf(db, rows);
  return rows.map((r) => toView(r, creators));
}

export async function getKeyWebhook(db: Db, actor: Actor, keyId: string, webhookId: string): Promise<ApiKeyWebhookView> {
  await assertManageable(db, actor, keyId);
  return viewOf(db, await webhookOf(db, keyId, webhookId));
}

export async function createKeyWebhook(
  db: Db,
  actor: Actor,
  keyId: string,
  body: { name: string; url: string; events: readonly string[] },
  encryptionKey: Buffer,
  httpsDeps?: PublicHttpsDeps,
): Promise<ApiKeyWebhookWithSecret> {
  const key = await assertManageable(db, actor, keyId);
  await assertPublicUrl(body.url, httpsDeps);
  const secret = newSecret();
  const row = await db.transaction(async (tx) => {
    // Il tetto per chiave: la riga della chiave serializza le creazioni concorrenti.
    await tx.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.id, keyId)).for("update");
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(apiKeyWebhooks).where(eq(apiKeyWebhooks.apiKeyId, keyId))) as [{ n: number }];
    if (n >= WEBHOOK_LIMIT_PER_KEY) throw new RoleRuleError(409, "webhook_limit", `At most ${WEBHOOK_LIMIT_PER_KEY} webhooks per API key`);
    const [created] = await tx
      .insert(apiKeyWebhooks)
      .values({ apiKeyId: keyId, name: body.name, url: body.url, events: [...new Set(body.events)], secretEncrypted: encrypt(secret, encryptionKey), createdByUserId: actor.id })
      .returning();
    await recordWebhookChange(tx, actor, "webhook_created", { id: keyId, ...key }, created!);
    return created!;
  });
  return { ...(await viewOf(db, row)), secret };
}

export async function updateKeyWebhook(
  db: Db,
  actor: Actor,
  keyId: string,
  webhookId: string,
  patch: { name?: string; url?: string; events?: readonly string[]; enabled?: boolean },
  httpsDeps?: PublicHttpsDeps,
): Promise<ApiKeyWebhookView> {
  const key = await assertManageable(db, actor, keyId);
  const current = await webhookOf(db, keyId, webhookId);
  if (patch.url !== undefined && patch.url !== current.url) await assertPublicUrl(patch.url, httpsDeps);
  const row = await db.transaction(async (tx) => {
    const before = await webhookOf(tx, keyId, webhookId, { lock: true });
    const set: Partial<typeof apiKeyWebhooks.$inferInsert> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.url !== undefined) set.url = patch.url;
    if (patch.events !== undefined) set.events = [...new Set(patch.events)];
    // Riaccendere riparte da zero (contatori e motivo); spegnere a mano lo dice.
    if (patch.enabled === true && !before.enabled) Object.assign(set, { enabled: true, disabledReason: null, consecutiveFailures: 0, firstFailureAt: null });
    if (patch.enabled === false && before.enabled) Object.assign(set, { enabled: false, disabledReason: "manual" });
    if (Object.keys(set).length === 0) return before;
    const [after] = await tx.update(apiKeyWebhooks).set(set).where(eq(apiKeyWebhooks.id, webhookId)).returning();
    await recordWebhookChange(tx, actor, "webhook_updated", { id: keyId, ...key }, after!);
    return after!;
  });
  return viewOf(db, row);
}

export async function rotateKeyWebhookSecret(db: Db, actor: Actor, keyId: string, webhookId: string, encryptionKey: Buffer): Promise<ApiKeyWebhookWithSecret> {
  const key = await assertManageable(db, actor, keyId);
  const secret = newSecret();
  const row = await db.transaction(async (tx) => {
    await webhookOf(tx, keyId, webhookId, { lock: true });
    const [after] = await tx.update(apiKeyWebhooks).set({ secretEncrypted: encrypt(secret, encryptionKey), secretRotatedAt: new Date() }).where(eq(apiKeyWebhooks.id, webhookId)).returning();
    await recordWebhookChange(tx, actor, "webhook_secret_rotated", { id: keyId, ...key }, after!);
    return after!;
  });
  return { ...(await viewOf(db, row)), secret };
}

export async function deleteKeyWebhook(db: Db, actor: Actor, keyId: string, webhookId: string): Promise<void> {
  const key = await assertManageable(db, actor, keyId);
  await db.transaction(async (tx) => {
    const before = await webhookOf(tx, keyId, webhookId, { lock: true });
    await recordWebhookChange(tx, actor, "webhook_deleted", { id: keyId, ...key }, before);
    await tx.delete(apiKeyWebhooks).where(eq(apiKeyWebhooks.id, webhookId));
  });
}

/** La prova: una consegna `webhook.ping` (un evento nuovo), che il worker manda come le altre. */
export async function queueKeyWebhookPing(db: Db, actor: Actor, keyId: string, webhookId: string): Promise<ApiKeyWebhookDelivery> {
  await assertManageable(db, actor, keyId);
  const webhook = await webhookOf(db, keyId, webhookId);
  if (!webhook.enabled) throw new RoleRuleError(409, "webhook_disabled", "The webhook is turned off");
  const [row] = await db
    .insert(apiKeyWebhookDeliveries)
    .values({ webhookId, eventId: randomUUID(), eventType: "webhook.ping", projectId: PING_PROJECT_ID, eventPayload: { webhookId }, occurredAt: new Date() })
    .returning();
  return toDeliveryView(row!);
}

/** Lo storico (ultimi 30 giorni), dal più recente, a pagine col cursore `<createdAt>|<id>`. */
export async function listKeyWebhookDeliveries(
  db: Db,
  actor: Actor,
  keyId: string,
  webhookId: string,
  query: { status?: "pending" | "sent" | "failed" | "skipped"; cursor?: string; limit?: number },
): Promise<{ items: ApiKeyWebhookDelivery[]; nextCursor: string | null }> {
  await assertManageable(db, actor, keyId);
  await webhookOf(db, keyId, webhookId);
  const limit = Math.min(query.limit ?? 50, 100);
  let after: SQL | undefined;
  if (query.cursor) {
    const [at, id] = query.cursor.split("|");
    const when = new Date(at ?? "");
    if (!id || Number.isNaN(when.getTime())) throw new RoleRuleError(400, "invalid_cursor", "Invalid cursor");
    after = or(lt(apiKeyWebhookDeliveries.createdAt, when), and(eq(apiKeyWebhookDeliveries.createdAt, when), lt(apiKeyWebhookDeliveries.id, id)));
  }
  const rows = await db
    .select()
    .from(apiKeyWebhookDeliveries)
    .where(
      and(
        eq(apiKeyWebhookDeliveries.webhookId, webhookId),
        gte(apiKeyWebhookDeliveries.createdAt, sql`now() - make_interval(days => ${WEBHOOK_DELIVERY_RETENTION_DAYS})`),
        query.status ? eq(apiKeyWebhookDeliveries.status, query.status) : undefined,
        after,
      ),
    )
    .orderBy(desc(apiKeyWebhookDeliveries.createdAt), desc(apiKeyWebhookDeliveries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page.map(toDeliveryView), nextCursor: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null };
}

/** Rinviare: una consegna NUOVA in attesa, con lo stesso evento e la stessa fotografia, legata a quella di prima. */
export async function resendKeyWebhookDelivery(db: Db, actor: Actor, keyId: string, webhookId: string, deliveryId: string): Promise<ApiKeyWebhookDelivery> {
  await assertManageable(db, actor, keyId);
  const webhook = await webhookOf(db, keyId, webhookId);
  if (!webhook.enabled) throw new RoleRuleError(409, "webhook_disabled", "The webhook is turned off");
  const [original] = await db
    .select()
    .from(apiKeyWebhookDeliveries)
    .where(and(eq(apiKeyWebhookDeliveries.id, deliveryId), eq(apiKeyWebhookDeliveries.webhookId, webhookId)));
  if (!original) throw notFound();
  const [row] = await db
    .insert(apiKeyWebhookDeliveries)
    .values({
      webhookId,
      eventId: original.eventId,
      eventType: original.eventType,
      projectId: original.projectId,
      objectId: original.objectId,
      eventPayload: original.eventPayload,
      occurredAt: original.occurredAt,
      resendOf: original.id,
    })
    .returning();
  return toDeliveryView(row!);
}
