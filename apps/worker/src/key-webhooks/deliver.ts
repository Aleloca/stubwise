import { and, eq, isNull, sql } from "drizzle-orm";
import { apiKeys, apiKeyWebhookDeliveries, apiKeyWebhooks, decrypt, users, type Db } from "@stubwise/db";
import { postPublicHttps, projectPermissionsOfUser, publishWebhookDisabled, webhookSignature, type PublicHttpsDeps } from "@stubwise/notifications";
import { DATA_EVENT_CATALOG, WEBHOOK_DISABLE_AFTER, WEBHOOK_RETRY_DELAYS_MS, type DataEventEnvelope, type DataEventType } from "@stubwise/shared";
import { renderEventData, type RenderDeps } from "./render.js";

/**
 * La CONSEGNA dei webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic
 * 2026; invariante `docs/invariants/api-webhooks.md`). Per ogni consegna
 * dovuta: il webhook è acceso? la chiave è viva? la chiave vede ancora il
 * progetto (permessi rivalutati a OGNI tentativo)? Poi `data` dalla resa,
 * l'involucro firmato e una POST anti-SSRF (`postPublicHttps`: niente
 * indirizzi interni, niente redirect). Almeno una volta: chi riceve deduplica
 * su `id` (l'evento).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DeliveryRow = typeof apiKeyWebhookDeliveries.$inferSelect;

export const DELIVER_BATCH = 20;
export const DELIVERY_TIMEOUT_MS = 10_000;
/** Tentativi in tutto: uno subito più uno per ogni distanza. */
export const MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;
/** La resa da riprovare (il server non ha risposto) torna fra poco, senza contare. */
const RENDER_RETRY_MS = 60_000;
/**
 * …ma non per sempre: una resa che fallisce da più di 24 ore dalla nascita
 * della consegna (`created_at`: un rinvio ha il suo tempo) la chiude `failed`
 * con `render_unavailable`. Non conta contro il destinatario (nessun
 * contatore del webhook): non è colpa sua. La stessa finestra dello spegnimento.
 */
export const RENDER_GIVE_UP_MS = WEBHOOK_DISABLE_AFTER.hours * 3_600_000;

export interface DeliverDeps {
  db: Db;
  encryptionKey: Buffer;
  serverUrl: string;
  /** La resa (il server): iniettabile nei test. */
  fetchImpl?: typeof fetch;
  /** DNS e connessione verso il destinatario: iniettabili nei test. */
  httpsDeps?: PublicHttpsDeps;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * Reclama le consegne dovute e, nello stesso UPDATE, conta il tentativo e
 * fissa il prossimo (`WEBHOOK_RETRY_DELAYS_MS`; dopo l'ultimo, nessuno).
 * `FOR UPDATE SKIP LOCKED`: due worker non prendono la stessa riga.
 */
export async function claimDueKeyWebhookDeliveries(db: Db, limit = DELIVER_BATCH): Promise<DeliveryRow[]> {
  const delays = `array[${WEBHOOK_RETRY_DELAYS_MS.map((ms) => Math.round(ms / 1000)).join(",")}]::int[]`;
  return db
    .update(apiKeyWebhookDeliveries)
    .set({
      attempts: sql`${apiKeyWebhookDeliveries.attempts} + 1`,
      nextAttemptAt: sql`case when ${apiKeyWebhookDeliveries.attempts} < ${WEBHOOK_RETRY_DELAYS_MS.length}
        then now() + make_interval(secs => (${sql.raw(delays)})[${apiKeyWebhookDeliveries.attempts} + 1]) else null end`,
    })
    .where(
      sql`${apiKeyWebhookDeliveries.id} in (
        select id from api_key_webhook_deliveries
        where status = 'pending' and next_attempt_at <= now()
        order by next_attempt_at
        limit ${limit}
        for update skip locked
      )`,
    )
    .returning();
}

async function close(db: Db | Tx, id: string, set: Partial<typeof apiKeyWebhookDeliveries.$inferInsert>): Promise<void> {
  await db.update(apiKeyWebhookDeliveries).set(set).where(and(eq(apiKeyWebhookDeliveries.id, id), eq(apiKeyWebhookDeliveries.status, "pending")));
}

/**
 * Lo spegnimento automatico: nessun 2xx da 24 ore (la serie di errori dura da
 * almeno tanto) E almeno 10 fallimenti di fila. Le consegne in attesa si
 * chiudono `skipped/webhook_disabled`; la card va a chi ha configurato il
 * webhook (o, se non c'è più o è disattivato, a chi ha creato la chiave).
 */
export async function disableIfFailing(tx: Db | Tx, webhookId: string, log?: (msg: string) => void): Promise<boolean> {
  const [off] = await tx
    .update(apiKeyWebhooks)
    .set({ enabled: false, disabledReason: "failures" })
    .where(
      and(
        eq(apiKeyWebhooks.id, webhookId),
        eq(apiKeyWebhooks.enabled, true),
        sql`${apiKeyWebhooks.consecutiveFailures} >= ${WEBHOOK_DISABLE_AFTER.failures}`,
        sql`${apiKeyWebhooks.firstFailureAt} <= now() - make_interval(hours => ${WEBHOOK_DISABLE_AFTER.hours})`,
        sql`(${apiKeyWebhooks.lastSuccessAt} is null or ${apiKeyWebhooks.lastSuccessAt} <= now() - make_interval(hours => ${WEBHOOK_DISABLE_AFTER.hours}))`,
      ),
    )
    .returning({ createdBy: apiKeyWebhooks.createdByUserId, apiKeyId: apiKeyWebhooks.apiKeyId });
  if (!off) return false;
  await tx
    .update(apiKeyWebhookDeliveries)
    .set({ status: "skipped", skipReason: "webhook_disabled", nextAttemptAt: null })
    .where(and(eq(apiKeyWebhookDeliveries.webhookId, webhookId), eq(apiKeyWebhookDeliveries.status, "pending")));
  const active = async (id: string | null) =>
    id !== null && (await tx.select({ id: users.id }).from(users).where(and(eq(users.id, id), isNull(users.deactivatedAt), eq(users.isApiKey, false)))).length > 0;
  const [key] = await tx.select({ createdBy: apiKeys.createdByUserId }).from(apiKeys).where(eq(apiKeys.id, off.apiKeyId));
  const recipient = (await active(off.createdBy)) ? off.createdBy : (await active(key?.createdBy ?? null)) ? key!.createdBy : null;
  if (recipient) await publishWebhookDisabled(tx, { webhookId, recipientUserId: recipient });
  else log?.(`[key-webhooks] webhook ${webhookId} spento dopo gli errori: nessuno a cui dirlo`);
  return true;
}

/** Il webhook, la chiave e l'utente di servizio di una consegna, letti ADESSO. */
async function contextOf(db: Db, webhookId: string) {
  const [row] = await db
    .select({
      enabled: apiKeyWebhooks.enabled,
      url: apiKeyWebhooks.url,
      secretEncrypted: apiKeyWebhooks.secretEncrypted,
      apiKeyId: apiKeys.id,
      revokedAt: apiKeys.revokedAt,
      expiresAt: apiKeys.expiresAt,
      serviceUserId: apiKeys.serviceUserId,
      serviceUserDeactivatedAt: users.deactivatedAt,
    })
    .from(apiKeyWebhooks)
    .innerJoin(apiKeys, eq(apiKeys.id, apiKeyWebhooks.apiKeyId))
    .innerJoin(users, eq(users.id, apiKeys.serviceUserId))
    .where(eq(apiKeyWebhooks.id, webhookId));
  return row ?? null;
}

/** I campi della fotografia che non sono `data` (l'identità per la resa e i `changes`). */
function changesOf(payload: Record<string, unknown>): string[] | undefined {
  return Array.isArray(payload.changes) ? (payload.changes.filter((c) => typeof c === "string") as string[]) : undefined;
}
/** Nella fotografia, ma mai nei dati consegnati: servono a decidere (i `changes` vanno nell'involucro). */
const NOT_DATA: ReadonlySet<string> = new Set(["changes", "requestedByUserId"]);
function snapshotData(type: DataEventType, payload: Record<string, unknown>): unknown {
  if (type === "webhook.ping") return { webhookId: payload.webhookId };
  return Object.fromEntries(Object.entries(payload).filter(([k]) => !NOT_DATA.has(k)));
}

/**
 * Le cancellazioni di task e commenti (review della fetta 3, 1): dicono id,
 * codice e titolo di una task, che si legge con `tickets.view_all` O da
 * richiedente (`visibleTasksCondition` del server). La stessa regola qui,
 * sul richiedente congelato nella fotografia.
 */
const TASK_SCOPED: ReadonlySet<DataEventType> = new Set(["task.deleted", "comment.deleted"]);

/** Un giro di consegna: reclama, decide e invia. Restituisce le consegne trattate. */
export async function deliverDueOnce(deps: DeliverDeps): Promise<number> {
  const { db } = deps;
  const claimed = await claimDueKeyWebhookDeliveries(db);
  for (const delivery of claimed) {
    try {
      await deliverOne(deps, delivery);
    } catch (error) {
      deps.log?.(`[key-webhooks] consegna ${delivery.id} fallita in modo inatteso: ${(error as Error).message}`);
    }
  }
  return claimed.length;
}

async function deliverOne(deps: DeliverDeps, delivery: DeliveryRow): Promise<void> {
  const { db } = deps;
  const now = () => new Date(deps.now?.() ?? Date.now());
  const type = delivery.eventType as DataEventType;
  const ctx = await contextOf(db, delivery.webhookId);
  if (!ctx || !ctx.enabled) return close(db, delivery.id, { status: "skipped", skipReason: "webhook_disabled", nextAttemptAt: null });
  const keyLive = ctx.revokedAt === null && ctx.serviceUserDeactivatedAt === null && (ctx.expiresAt === null || ctx.expiresAt.getTime() > now().getTime());
  if (!keyLive) return close(db, delivery.id, { status: "skipped", skipReason: "key_inactive", nextAttemptAt: null });
  const entry = DATA_EVENT_CATALOG[type];
  if (type !== "webhook.ping") {
    // Il filtro dei permessi si rivaluta a OGNI tentativo: una chiave ristretta dopo non riceve più.
    const perms = await projectPermissionsOfUser(db, ctx.serviceUserId, delivery.projectId);
    if (!perms || (entry.readPermission !== null && !perms.has(entry.readPermission))) {
      return close(db, delivery.id, { status: "skipped", skipReason: "not_visible", nextAttemptAt: null });
    }
    if (TASK_SCOPED.has(type) && !perms.has("tickets.view_all") && delivery.eventPayload.requestedByUserId !== ctx.serviceUserId) {
      return close(db, delivery.id, { status: "skipped", skipReason: "not_visible", nextAttemptAt: null });
    }
  }
  const payload = delivery.eventPayload;
  let data: unknown;
  if (entry.render === null) data = snapshotData(type, payload);
  else {
    const renderDeps: RenderDeps = { serverUrl: deps.serverUrl, encryptionKey: deps.encryptionKey, db, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) };
    const rendered = await renderEventData(renderDeps, ctx.apiKeyId, { type, projectId: delivery.projectId, objectId: delivery.objectId, payload });
    if (!rendered.ok && "retry" in rendered) {
      if (now().getTime() - delivery.createdAt.getTime() > RENDER_GIVE_UP_MS) {
        return close(db, delivery.id, { status: "failed", nextAttemptAt: null, lastError: "render_unavailable" });
      }
      // Il server non ha risposto: non è colpa del destinatario. Nessun contatore, e il tentativo non conta.
      await db
        .update(apiKeyWebhookDeliveries)
        .set({ attempts: sql`greatest(${apiKeyWebhookDeliveries.attempts} - 1, 0)`, nextAttemptAt: new Date(now().getTime() + RENDER_RETRY_MS), lastError: "render_unavailable" })
        .where(eq(apiKeyWebhookDeliveries.id, delivery.id));
      return;
    }
    if (!rendered.ok) return close(db, delivery.id, { status: "skipped", skipReason: rendered.reason, nextAttemptAt: null });
    data = rendered.data;
  }
  const changes = type.endsWith(".updated") ? changesOf(payload) : undefined;
  const envelope: DataEventEnvelope = {
    id: delivery.eventId,
    type,
    occurredAt: delivery.occurredAt.toISOString(),
    projectId: delivery.projectId,
    ...(changes ? { changes } : {}),
    data,
  };
  const body = JSON.stringify(envelope);
  const t = Math.floor(now().getTime() / 1000);
  const result = await postPublicHttps(
    {
      url: ctx.url,
      headers: {
        "content-type": "application/json",
        "user-agent": "Stubwise-Webhooks/1",
        "x-stubwise-event": type,
        "x-stubwise-delivery": delivery.id,
        "x-stubwise-signature": webhookSignature(decrypt(ctx.secretEncrypted, deps.encryptionKey), body, t),
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    },
    deps.httpsDeps,
  );
  const ok = result.ok && result.status >= 200 && result.status < 300;
  await db.transaction(async (tx) => {
    if (ok) {
      await close(tx, delivery.id, { status: "sent", sentAt: now(), lastStatusCode: result.status, lastError: null, durationMs: result.durationMs, nextAttemptAt: null });
      await tx
        .update(apiKeyWebhooks)
        .set({ consecutiveFailures: 0, firstFailureAt: null, lastSuccessAt: now() })
        .where(eq(apiKeyWebhooks.id, delivery.webhookId));
      return;
    }
    const status = result.ok ? result.status : null;
    const gone = status === 410;
    const final = gone || delivery.attempts >= MAX_ATTEMPTS;
    await close(tx, delivery.id, {
      ...(final ? { status: "failed" as const, nextAttemptAt: null } : {}),
      lastStatusCode: status,
      lastError: result.ok ? `http_${result.status}` : result.error,
      durationMs: result.durationMs,
    });
    await tx
      .update(apiKeyWebhooks)
      .set({
        consecutiveFailures: sql`${apiKeyWebhooks.consecutiveFailures} + 1`,
        firstFailureAt: sql`coalesce(${apiKeyWebhooks.firstFailureAt}, now())`,
        lastFailureAt: now(),
      })
      .where(eq(apiKeyWebhooks.id, delivery.webhookId));
    await disableIfFailing(tx, delivery.webhookId, deps.log);
  });
}
