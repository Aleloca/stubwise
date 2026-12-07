import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * Il token di RESA dei webhook delle chiavi API (fetta 3 di «API pubbliche», 7
 * dic 2026). Il worker lo emette per chiedere al server la rotta GET pubblica
 * che dà `data` di un evento, COME LA CHIAVE (stessa forma, stesso filtro dei
 * permessi, valutato all'invio). Senza tabella: un HMAC con una chiave
 * derivata da `ENCRYPTION_KEY` (uguale fra server e worker), che dura 60
 * secondi. Il server lo accetta SOLO sulle rotte di resa (`WEBHOOK_RENDER_ROUTES`).
 */

export const WEBHOOK_RENDER_TOKEN_PREFIX = "stw_whr_";
/** Oltre questo nel futuro un `exp` non si accetta (un token non si conia a lunga scadenza). */
const MAX_FUTURE_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function renderKey(encryptionKey: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", encryptionKey, Buffer.alloc(0), "stubwise-webhook-render", 32));
}

function mac(encryptionKey: Buffer, apiKeyId: string, exp: number): string {
  return createHmac("sha256", renderKey(encryptionKey)).update(`${apiKeyId}.${exp}`).digest("base64url");
}

/** `stw_whr_<apiKeyId>.<expUnix>.<hmac base64url>`. */
export function issueWebhookRenderToken(encryptionKey: Buffer, apiKeyId: string, ttlMs = 60_000, now: number = Date.now()): string {
  const exp = Math.floor((now + ttlMs) / 1000);
  return `${WEBHOOK_RENDER_TOKEN_PREFIX}${apiKeyId}.${exp}.${mac(encryptionKey, apiKeyId, exp)}`;
}

/** La chiave del token, o null: malformato, firma sbagliata (confronto in tempo costante), scaduto, o con un `exp` troppo lontano. */
export function verifyWebhookRenderToken(encryptionKey: Buffer, token: string, now: number = Date.now()): { apiKeyId: string } | null {
  if (!token.startsWith(WEBHOOK_RENDER_TOKEN_PREFIX)) return null;
  const parts = token.slice(WEBHOOK_RENDER_TOKEN_PREFIX.length).split(".");
  if (parts.length !== 3) return null;
  const [apiKeyId, expText, signature] = parts as [string, string, string];
  if (!UUID.test(apiKeyId) || !/^\d{1,12}$/.test(expText)) return null;
  const exp = Number(expText);
  const expected = Buffer.from(mac(encryptionKey, apiKeyId, exp));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const nowSeconds = Math.floor(now / 1000);
  if (exp <= nowSeconds || exp > nowSeconds + MAX_FUTURE_SECONDS) return null;
  return { apiKeyId };
}
