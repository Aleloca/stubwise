import { STORED_DATA_EVENT_TYPES, WEBHOOK_LIMIT_PER_KEY, type DataEventType } from "@stubwise/shared";
import { forgetSecret, storeSecret } from "../admin/secrets";
import { refuse as adminRefuse, nameOf } from "../admin/common";
import { recordChange } from "../changelog/index";
import { changedFields } from "../changelog/settingValues";
import { gate, now, state } from "../store";
import { notFound, writer } from "../writer";
import { managedApiKey } from "./apiKeys";
import { reauthRefusal } from "./common";
import type { ApiKeyRecord, ApiKeyWebhookDeliveryRecord, ApiKeyWebhookRecord } from "./state";
import type { InstanceResult } from "./types";

// I webhook delle chiavi API (API pubbliche, fetta 3, Task 9): N per chiave
// (al più `WEBHOOK_LIMIT_PER_KEY`), li gestisce chi gestisce la chiave su
// TUTTO il perimetro (`managedApiKey`); per chiunque altro, anche chi vede la
// chiave in sola lettura, la chiave «non c'è» (404 `not_found`). Il finto
// applica le regole del server (Task 6):
// - l'URL: solo https, porta 443, niente credenziali né `localhost`
//   (`invalid_url`), niente indirizzi privati scritti come IP
//   (`blocked_address`: il server risolve anche i nomi, il finto no);
// - gli eventi: almeno uno, senza doppioni, mai il ping (lo manda la prova);
// - il segreto (`whsec_…`) esce UNA volta, da crea e rigenera, entrambe con
//   la riconferma; cambiare l'URL la chiede, il resto no;
// - spegnere dice `manual`; riaccendere azzera i fallimenti;
// - la prova è un ping in attesa (progetto zero); prova e rinvio su un
//   webhook spento sono `webhook_disabled`.
// Il registro: la voce d'istanza e una di progetto in ogni progetto della
// chiave a elenco, con l'host e il nome della chiave; mai l'URL né il segreto.

export interface ApiKeyWebhookView {
  id: string;
  apiKeyId: string;
  name: string;
  url: string;
  events: DataEventType[];
  enabled: boolean;
  disabledReason: "manual" | "failures" | null;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  secretRotatedAt: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  /**
   * Nella build app: il server ha eventi che questo client non conosce (un
   * server più nuovo). La pagina non ne cambia gli eventi, per non
   * toglierglieli. Nel prototipo non capita.
   */
  unknownEvents?: boolean;
}

export interface ApiKeyWebhookDelivery {
  id: string;
  eventId: string;
  /** Un tipo di `DATA_EVENT_TYPES`, o uno che questo client non conosce (un server più nuovo). */
  eventType: string;
  projectId: string;
  /** `unknown`: uno stato che questo client non conosce. */
  status: "pending" | "sent" | "failed" | "skipped" | "unknown";
  skipReason: "not_visible" | "gone" | "webhook_disabled" | "key_inactive" | "unknown" | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastStatusCode: number | null;
  /** Un codice breve (`timeout`, `http_500`…), mai il corpo della risposta. */
  lastError: string | null;
  durationMs: number | null;
  resendOf: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface ApiKeyWebhookInput {
  name: string;
  url: string;
  events: string[];
}

export type ApiKeyWebhookPatch = Partial<ApiKeyWebhookInput> & { enabled?: boolean };

export type DeliveryStatus = Exclude<ApiKeyWebhookDelivery["status"], "unknown">;

/** Il progetto del ping (non c'è un progetto: la prova non è un dato). */
export const PING_PROJECT_ID = "00000000-0000-0000-0000-000000000000";
const NAME_MAX = 80;
const URL_MAX = 2000;
const PAGE = 25;
const STORED: ReadonlySet<string> = new Set(STORED_DATA_EVENT_TYPES);

const hooks = (): ApiKeyWebhookRecord[] => state.instance.apiKeyWebhooks;
const deliveries = (): ApiKeyWebhookDeliveryRecord[] => state.instance.apiKeyWebhookDeliveries;

const viewOf = (w: ApiKeyWebhookRecord): ApiKeyWebhookView => ({
  id: w.id,
  apiKeyId: w.apiKeyId,
  name: w.name,
  url: w.url,
  events: w.events as DataEventType[],
  enabled: w.enabled,
  disabledReason: w.disabledReason,
  consecutiveFailures: w.consecutiveFailures,
  lastSuccessAt: w.lastSuccessAt,
  lastFailureAt: w.lastFailureAt,
  secretRotatedAt: w.secretRotatedAt,
  createdBy: w.createdById ? { id: w.createdById, name: nameOf(w.createdById) ?? "" } : null,
  createdAt: w.createdAt,
});

const deliveryOf = (d: ApiKeyWebhookDeliveryRecord): ApiKeyWebhookDelivery => {
  const out: Omit<ApiKeyWebhookDeliveryRecord, "webhookId"> & { webhookId?: string } = { ...d };
  delete out.webhookId;
  return out;
};

/** Un indirizzo privato scritto come IP: loopback, reti private, link-local, IPv6 locali. */
function isPrivateLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(":")) return h === "::1" || h === "::" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
  return false;
}

/** Il motivo per cui un URL non va, o `null`. */
function urlRefusal(raw: string): "invalid_url" | "blocked_address" | null {
  const value = raw.trim();
  if (value.length > URL_MAX) return "invalid_url";
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return "invalid_url";
  }
  if (u.protocol !== "https:" || u.username || u.password) return "invalid_url";
  if (u.port && u.port !== "443") return "invalid_url";
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return "invalid_url";
  return isPrivateLiteral(host) ? "blocked_address" : null;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

function invalidOf(input: Partial<ApiKeyWebhookInput>): string | null {
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 1 || n.length > NAME_MAX) return "name";
  }
  if (input.url !== undefined) {
    const bad = urlRefusal(input.url);
    if (bad) return bad;
  }
  if (input.events !== undefined) {
    const e = input.events;
    if (e.length === 0 || new Set(e).size !== e.length || e.some((x) => !STORED.has(x))) return "events";
  }
  return null;
}

/** Gli eventi scelti, nell'ordine del catalogo. */
const ordered = (events: readonly string[]): string[] => STORED_DATA_EVENT_TYPES.filter((t) => events.includes(t));

function record(me: string, verb: "created" | "updated" | "deleted" | "secret_rotated", key: ApiKeyRecord, w: ApiKeyWebhookRecord, diff?: { before: string; after: string }) {
  const object = { type: "api_key_webhook", id: w.id, label: w.name };
  const params = { key: key.name, host: hostOf(w.url), events: String(w.events.length) };
  recordChange({ kind: `api_key.webhook_${verb}`, actorId: me, projectId: null, object, params, ...diff });
  if (key.allProjects) return;
  for (const projectId of key.projectIds) {
    if (!state.projects.some((p) => p.id === projectId)) continue;
    recordChange({ kind: `project.api_key_webhook_${verb}`, actorId: me, projectId, object, params, ...diff });
  }
}

/** La chiave e il webhook che `me` gestisce, o il rifiuto `not_found`. */
function managed(me: string, keyId: string, webhookId?: string): { key: ApiKeyRecord; hook: ApiKeyWebhookRecord | null } | null {
  const key = managedApiKey(me, keyId);
  if (!key) return null;
  if (webhookId === undefined) return { key, hook: null };
  const hook = hooks().find((w) => w.id === webhookId && w.apiKeyId === key.id);
  return hook ? { key, hook } : null;
}

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}-${Date.parse(now())}`;

// --- letture -------------------------------------------------------------------

/** I webhook di una chiave, dal più vecchio. `not_found` se chi guarda non gestisce la chiave. */
export async function listKeyWebhooks(keyId: string): Promise<ApiKeyWebhookView[]> {
  const me = await gate("instance.listKeyWebhooks");
  const m = managed(me, keyId);
  if (!m) throw notFound();
  return hooks()
    .filter((w) => w.apiKeyId === keyId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(viewOf);
}

export async function getKeyWebhook(keyId: string, webhookId: string): Promise<ApiKeyWebhookView> {
  const me = await gate("instance.getKeyWebhook");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) throw notFound();
  return viewOf(m.hook);
}

/** Le consegne di un webhook, dalla più recente, a pagine (`cursor` = l'id dell'ultima della pagina prima). */
export async function listKeyWebhookDeliveries(
  keyId: string,
  webhookId: string,
  query: { status?: DeliveryStatus; cursor?: string } = {},
): Promise<{ items: ApiKeyWebhookDelivery[]; nextCursor: string | null }> {
  const me = await gate("instance.listKeyWebhookDeliveries");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) throw notFound();
  const all = deliveries()
    .filter((d) => d.webhookId === webhookId && (!query.status || d.status === query.status))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const from = query.cursor ? all.findIndex((d) => d.id === query.cursor) + 1 : 0;
  const page = all.slice(from, from + PAGE);
  return { items: page.map(deliveryOf), nextCursor: from + PAGE < all.length ? (page.at(-1)?.id ?? null) : null };
}

// --- scritture -----------------------------------------------------------------

/** Un webhook nuovo, con la riconferma: la vista più `secret`, l'UNICA volta che esce. */
export async function createKeyWebhook(
  keyId: string,
  input: ApiKeyWebhookInput,
): Promise<InstanceResult<{ webhook: ApiKeyWebhookView; secret: string }>> {
  const me = await writer("instance.createKeyWebhook");
  const m = managed(me, keyId);
  if (!m) return adminRefuse.notFound();
  const bad = invalidOf(input);
  if (bad) return adminRefuse.invalid(bad);
  if (hooks().filter((w) => w.apiKeyId === keyId).length >= WEBHOOK_LIMIT_PER_KEY) return adminRefuse.invalid("webhook_limit");
  const reauth = reauthRefusal(me, "instance.createKeyWebhook");
  if (reauth) return reauth;
  const id = nextId("kwh");
  const secret = storeSecret("api_key_webhook", id);
  const w: ApiKeyWebhookRecord = {
    id,
    apiKeyId: keyId,
    name: input.name.trim(),
    url: input.url.trim(),
    events: ordered(input.events),
    enabled: true,
    disabledReason: null,
    consecutiveFailures: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    secretId: secret.id,
    secretRotatedAt: now(),
    createdById: me,
    createdAt: now(),
  };
  hooks().push(w);
  record(me, "created", m.key, w);
  return { ok: true, webhook: viewOf(w), secret: secret.value };
}

/** Nome, URL, eventi, acceso: cambiare l'URL chiede la riconferma; riaccendere azzera i fallimenti. */
export async function updateKeyWebhook(
  keyId: string,
  webhookId: string,
  patch: ApiKeyWebhookPatch,
): Promise<InstanceResult<{ webhook: ApiKeyWebhookView }>> {
  const me = await writer("instance.updateKeyWebhook");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) return adminRefuse.notFound();
  const w = m.hook;
  const bad = invalidOf(patch);
  if (bad) return adminRefuse.invalid(bad);
  const next = {
    name: patch.name?.trim() ?? w.name,
    url: patch.url?.trim() ?? w.url,
    events: patch.events ? ordered(patch.events) : w.events,
    enabled: patch.enabled ?? w.enabled,
  };
  if (next.url !== w.url) {
    const reauth = reauthRefusal(me, "instance.updateKeyWebhook");
    if (reauth) return reauth;
  }
  // Nel registro l'host, mai l'URL (che può portare un token nel percorso).
  const raw = changedFields(
    { name: w.name, host: hostOf(w.url), events: w.events, enabled: w.enabled },
    { name: next.name, host: hostOf(next.url), events: next.events, enabled: next.enabled },
  );
  const urlChanged = next.url !== w.url;
  const turnedOn = next.enabled && !w.enabled;
  const turnedOff = !next.enabled && w.enabled;
  Object.assign(w, next);
  if (turnedOn) Object.assign(w, { disabledReason: null, consecutiveFailures: 0 });
  if (turnedOff) w.disabledReason = "manual";
  // Un URL nuovo sullo stesso host non cambia il prima/dopo, ma è una modifica: entra nel registro.
  if (raw || urlChanged) record(me, "updated", m.key, w, raw ?? undefined);
  return { ok: true, webhook: viewOf(w) };
}

/** Un segreto nuovo, con la riconferma: il vecchio smette di firmare; il nuovo si vede una volta. */
export async function rotateKeyWebhookSecret(
  keyId: string,
  webhookId: string,
): Promise<InstanceResult<{ webhook: ApiKeyWebhookView; secret: string }>> {
  const me = await writer("instance.rotateKeyWebhookSecret");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) return adminRefuse.notFound();
  const reauth = reauthRefusal(me, "instance.rotateKeyWebhookSecret");
  if (reauth) return reauth;
  const w = m.hook;
  if (w.secretId) forgetSecret(w.secretId);
  const secret = storeSecret("api_key_webhook", w.id);
  w.secretId = secret.id;
  w.secretRotatedAt = now();
  record(me, "secret_rotated", m.key, w);
  return { ok: true, webhook: viewOf(w), secret: secret.value };
}

/** Elimina il webhook e le sue consegne. */
export async function deleteKeyWebhook(keyId: string, webhookId: string): Promise<InstanceResult> {
  const me = await writer("instance.deleteKeyWebhook");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) return adminRefuse.notFound();
  const w = m.hook;
  if (w.secretId) forgetSecret(w.secretId);
  state.instance.apiKeyWebhooks = hooks().filter((x) => x.id !== w.id);
  state.instance.apiKeyWebhookDeliveries = deliveries().filter((d) => d.webhookId !== w.id);
  record(me, "deleted", m.key, w);
  return { ok: true };
}

function pendingDelivery(w: ApiKeyWebhookRecord, base: Pick<ApiKeyWebhookDeliveryRecord, "eventId" | "eventType" | "projectId" | "resendOf">): ApiKeyWebhookDeliveryRecord {
  const d: ApiKeyWebhookDeliveryRecord = {
    id: nextId("kwd"),
    webhookId: w.id,
    ...base,
    status: "pending",
    skipReason: null,
    attempts: 0,
    nextAttemptAt: now(),
    lastStatusCode: null,
    lastError: null,
    durationMs: null,
    createdAt: now(),
    sentAt: null,
  };
  deliveries().push(d);
  return d;
}

/** La prova: un ping in attesa (il worker lo manda). Su un webhook spento: `webhook_disabled`. */
export async function testKeyWebhook(
  keyId: string,
  webhookId: string,
): Promise<InstanceResult<{ delivery: ApiKeyWebhookDelivery }>> {
  const me = await writer("instance.testKeyWebhook");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) return adminRefuse.notFound();
  if (!m.hook.enabled) return adminRefuse.invalid("webhook_disabled");
  const d = pendingDelivery(m.hook, { eventId: nextId("evt"), eventType: "webhook.ping", projectId: PING_PROJECT_ID, resendOf: null });
  return { ok: true, delivery: deliveryOf(d) };
}

/** Rinvia una consegna: una nuova in attesa, con `resendOf`. Su un webhook spento: `webhook_disabled`. */
export async function resendKeyWebhookDelivery(
  keyId: string,
  webhookId: string,
  deliveryId: string,
): Promise<InstanceResult<{ delivery: ApiKeyWebhookDelivery }>> {
  const me = await writer("instance.resendKeyWebhookDelivery");
  const m = managed(me, keyId, webhookId);
  if (!m?.hook) return adminRefuse.notFound();
  const source = deliveries().find((d) => d.id === deliveryId && d.webhookId === webhookId);
  if (!source) return adminRefuse.notFound();
  if (!m.hook.enabled) return adminRefuse.invalid("webhook_disabled");
  const d = pendingDelivery(m.hook, { eventId: source.eventId, eventType: source.eventType, projectId: source.projectId, resendOf: source.id });
  return { ok: true, delivery: deliveryOf(d) };
}
