import { maskedUrl } from "./url-credentials.js";
import { randomBytes } from "node:crypto";
import { encrypt, outgoingWebhooks, type Db } from "@stubwise/db";
import { checkPublicHttpsUrl, contentLanguageOf, sampleEventFor, sendableWebhook, sendToWebhook, webhookBody, type PublicHttpsDeps } from "@stubwise/notifications";
import {
  OUTGOING_WEBHOOK_LIMIT,
  type CreateOutgoingWebhookInput,
  type OutgoingWebhookEvent,
  type OutgoingWebhookView,
  type OutgoingWebhookWithSecret,
  type UpdateOutgoingWebhookInput,
} from "@stubwise/shared";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { changedFields, recordChange } from "./change-log.js";
import { RoleRuleError } from "./roles.js";

/**
 * Area 9, F3 (D-10 = b): i webhook in uscita. Il segreto lo genera il server
 * (32 byte), si salva cifrato, si mostra UNA volta (creazione, rigenerazione)
 * e non esce da nessuna lettura, log o voce del registro. L'URL non è un
 * segreto ([IN 4]). Al più `OUTGOING_WEBHOOK_LIMIT` per istanza.
 */

type Actor = { id: string; email: string };
type Row = typeof outgoingWebhooks.$inferSelect;
const LIMIT_LOCK = sql`select pg_advisory_xact_lock(hashtext('outgoing_webhooks_limit'))`;

export function toWebhookView(row: Row): OutgoingWebhookView {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    format: row.format,
    enabled: row.enabled,
    events: row.events as OutgoingWebhookEvent[],
    secretSet: row.secretEncrypted !== null,
    secretRotatedAt: row.secretRotatedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    lastTest: row.lastTestAt && row.lastTestOutcome ? { at: row.lastTestAt.toISOString(), outcome: row.lastTestOutcome, status: row.lastTestStatus } : null,
  };
}

const webhookObject = (row: { id: string; name: string }) => ({ type: "webhook", id: row.id, label: row.name });
const newSecret = () => randomBytes(32).toString("base64url");
const notFound = () => new RoleRuleError(404, "webhook_not_found", "Webhook not found");

/**
 * Decisione del maintainer (review di F3): un URL NUOVO chiede la riconferma,
 * perché portare gli invii firmati verso un host proprio è il modo di
 * raccoglierne i corpi. Vero quando `url` è dato e diverso da quello salvato
 * (`current` null = il webhook non c'è ancora: anche crearlo è un URL nuovo).
 */
export function changesWebhookUrl(current: string | null, url: string | undefined): boolean {
  return url !== undefined && url !== "" && url !== current;
}

/** L'URL salvato di un webhook (null se non esiste: allora decide il 404). */
export async function webhookUrlOf(db: Db, id: string): Promise<string | null> {
  const [row] = await db.select({ url: outgoingWebhooks.url }).from(outgoingWebhooks).where(eq(outgoingWebhooks.id, id));
  return row?.url ?? null;
}

export async function listWebhooks(db: Db): Promise<OutgoingWebhookView[]> {
  return (await db.select().from(outgoingWebhooks).orderBy(asc(outgoingWebhooks.createdAt))).map(toWebhookView);
}

/**
 * Fetta 3 di «API pubbliche» (decisione del maintainer del 7 dic 2026): un
 * URL che non è pubblico (porta diversa da 443, credenziali, `localhost`, un
 * indirizzo privato o di metadata scritto a mano) si rifiuta subito, 400
 * `url_not_public`. Un nome che risolve all'interno lo ferma l'invio
 * (`postPublicHttps`), che rilegge il DNS ogni volta.
 */
function assertPublicUrl(url: string): void {
  if (!checkPublicHttpsUrl(url).ok) throw new RoleRuleError(400, "url_not_public", "The webhook URL must be a public https address on port 443");
}

export async function createWebhook(db: Db, key: Buffer, actor: Actor, input: CreateOutgoingWebhookInput): Promise<OutgoingWebhookWithSecret> {
  assertPublicUrl(input.url);
  const secret = newSecret();
  const row = await db.transaction(async (tx) => {
    await tx.execute(LIMIT_LOCK);
    const [{ n }] = (await tx.select({ n: count() }).from(outgoingWebhooks)) as [{ n: number }];
    if (Number(n) >= OUTGOING_WEBHOOK_LIMIT) throw new RoleRuleError(409, "webhook_limit", `At most ${OUTGOING_WEBHOOK_LIMIT} webhooks`);
    const [created] = await tx
      .insert(outgoingWebhooks)
      .values({ ...input, secretEncrypted: encrypt(secret, key), secretRotatedAt: new Date(), createdByUserId: actor.id })
      .returning();
    await recordChange(tx, { type: "webhook.created", actor, projectId: null, data: { object: webhookObject(created!), params: { format: created!.format, events: created!.events } } });
    return created!;
  });
  return { ...toWebhookView(row), secret };
}

/** Il JSON di un prima/dopo con l'URL mascherato (e «cambiato» se la maschera non lo mostrerebbe). */
function maskWebhookUrlField(json: string, sameMask: boolean): string {
  const fields = JSON.parse(json) as Record<string, unknown>;
  if (typeof fields.url === "string") fields.url = maskedUrl(fields.url) + (sameMask ? " (cambiato)" : "");
  return JSON.stringify(fields);
}

export async function updateWebhook(db: Db, actor: Actor, id: string, patch: UpdateOutgoingWebhookInput): Promise<OutgoingWebhookView> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(outgoingWebhooks).where(eq(outgoingWebhooks.id, id)).for("update");
    if (!before) throw notFound();
    if (patch.url !== undefined && patch.url !== before.url) assertPublicUrl(patch.url);
    // Una patch vuota è una lettura (drizzle rifiuta un update senza colonne).
    if (Object.keys(patch).length === 0) return toWebhookView(before);
    // Cambiare indirizzo o formato rimette la prova a «mai provato» (come il prototipo).
    const retest = (patch.url !== undefined && patch.url !== before.url) || (patch.format !== undefined && patch.format !== before.format);
    const [after] = await tx
      .update(outgoingWebhooks)
      .set({ ...patch, ...(retest ? { lastTestAt: null, lastTestOutcome: null } : {}) })
      .where(eq(outgoingWebhooks.id, id))
      .returning();
    // Come il prototipo (`webhook.ts`, voce `fields`): i soli campi cambiati,
    // gli eventi come lista di id ordinata. Una modifica che non cambia niente
    // non scrive. L'URL NON entra com'è: per un webhook in uscita È un
    // segreto (Slack e simili lo portano nel percorso; [IN 4] è superata
    // dalla revisione del lotto 5 della parità MCP, I1) — entra come host e
    // ultime 4 cifre, e un cambio che le lascia uguali si vede lo stesso.
    const fields = (w: Row) => ({ name: w.name, url: w.url, format: w.format, enabled: w.enabled, events: [...w.events].sort() });
    const raw = changedFields(fields(before), fields(after!));
    const diff = raw && { before: maskWebhookUrlField(raw.before, false), after: maskWebhookUrlField(raw.after, maskedUrl(before.url) === maskedUrl(after!.url)) };
    if (diff) await recordChange(tx, { type: "webhook.updated", actor, projectId: null, data: { object: webhookObject(after!), ...diff } });
    return toWebhookView(after!);
  });
}

export async function rotateWebhookSecret(db: Db, key: Buffer, actor: Actor, id: string): Promise<OutgoingWebhookWithSecret> {
  const secret = newSecret();
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(outgoingWebhooks)
      .set({ secretEncrypted: encrypt(secret, key), secretRotatedAt: new Date() })
      .where(eq(outgoingWebhooks.id, id))
      .returning();
    if (!updated) throw notFound();
    // La voce dice solo «sostituito»: il tipo stesso.
    await recordChange(tx, { type: "webhook.secret_replaced", actor, projectId: null, data: { object: webhookObject(updated) } });
    return updated;
  });
  return { ...toWebhookView(row), secret };
}

export async function deleteWebhook(db: Db, actor: Actor, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(outgoingWebhooks).where(eq(outgoingWebhooks.id, id)).returning();
    if (!gone) throw notFound();
    await recordChange(tx, { type: "webhook.deleted", actor, projectId: null, data: { object: webhookObject(gone) } });
  });
}

/** La prova: un evento d'esempio, col formato e la firma di QUEL webhook (anche se è spento). */
export async function testWebhook(db: Db, key: Buffer, id: string, publicUrl: string, httpsDeps?: PublicHttpsDeps): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const webhook = await sendableWebhook(db, id, key, { includeDisabled: true });
  if (!webhook) throw notFound();
  const event = sampleEventFor("ticket.created", publicUrl)!;
  let result: { ok: boolean; status: number | null; error: string | null };
  try {
    const response = await sendToWebhook(webhook, event, await contentLanguageOf(db), { httpsDeps });
    result = { ok: true, status: response.status, error: null };
  } catch (error) {
    const status = /status (\d+)/.exec(String((error as Error).message))?.[1];
    result = { ok: false, status: status ? Number(status) : null, error: (error as Error).message };
  }
  // Rimandi, lotto 5: la prova si ricorda (`lastTest`). Review M-5: la
  // credenziale solo per 401/403; un altro errore è della destinazione.
  const outcome = result.ok
    ? "ok"
    : result.status === 401 || result.status === 403
      ? "invalid_credentials"
      : result.status !== null
        ? "destination_error"
        : "unreachable";
  // Solo se URL e formato sono ancora quelli provati: una modifica arrivata
  // durante la prova l'ha già tolta, e la prova di prima non vale più.
  await db
    .update(outgoingWebhooks)
    .set({ lastTestAt: new Date(), lastTestOutcome: outcome, lastTestStatus: result.status })
    .where(and(eq(outgoingWebhooks.id, id), eq(outgoingWebhooks.url, webhook.url), eq(outgoingWebhooks.format, webhook.format)));
  return result;
}

/** L'anteprima: il corpo che arriverebbe, coi template veri e un evento d'esempio. */
export async function previewWebhook(db: Db, format: "slack" | "discord" | "generic", event: OutgoingWebhookEvent, publicUrl: string) {
  const sample = sampleEventFor(event, publicUrl);
  if (!sample) throw new RoleRuleError(422, "event_not_live", "This event has no live notification yet");
  return { format, event, body: webhookBody(format, sample, await contentLanguageOf(db)) };
}
