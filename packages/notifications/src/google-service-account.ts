import { decrypt, instanceSettings, type Db } from "@stubwise/db";
import { parseServiceAccountKey, serviceAccountToken, type GoogleClientOptions, type ServiceAccountKey } from "@stubwise/google";
import { eq } from "drizzle-orm";

/**
 * Il service account Google DELL'ISTANZA (sviluppo prodotti, fetta 5, D1/D5):
 * la chiave sta cifrata su `instance_settings` e si decifra solo qui, per
 * chiedere un token. Lo usano server e worker (la creazione delle cartelle dei
 * traguardi, la loro sincronizzazione e il loro contenuto). La chiave non esce
 * mai da questo modulo: i chiamanti ricevono un access token.
 */
export interface ServiceAccountState {
  key: ServiceAccountKey;
  email: string;
  configuredAt: Date;
}

/** Il service account configurato, o null (nessuno, o una chiave che non si legge più). */
export async function loadServiceAccount(db: Db, encryptionKey: Buffer): Promise<ServiceAccountState | null> {
  const [row] = await db
    .select({ enc: instanceSettings.googleSaKeyEncrypted, email: instanceSettings.googleSaEmail, at: instanceSettings.googleSaConfiguredAt })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1));
  if (!row?.enc || !row.email || !row.at) return null;
  let json: string;
  try {
    json = decrypt(row.enc, encryptionKey);
  } catch {
    return null;
  }
  const parsed = parseServiceAccountKey(json);
  return parsed.ok ? { key: parsed.key, email: row.email, configuredAt: row.at } : null;
}

export type ServiceAccountTokenResult = { ok: true; accessToken: string; email: string } | { ok: false; error: "service_account_missing" | "token_failed" };

/** La cache del token, per processo: si rinnova 5 minuti prima della scadenza, o quando la chiave cambia (`configuredAt`). */
let cached: { configuredAt: number; accessToken: string; expiresAt: number } | null = null;

/** Per i test: dimentica il token in cache. */
export function resetServiceAccountTokenCache(): void {
  cached = null;
}

/** Un access token del service account, con la cache per processo. */
export async function serviceAccountAccessToken(
  db: Db,
  encryptionKey: Buffer,
  options: GoogleClientOptions & { now?: () => number } = {},
): Promise<ServiceAccountTokenResult> {
  const sa = await loadServiceAccount(db, encryptionKey);
  if (!sa) return { ok: false, error: "service_account_missing" };
  const now = options.now?.() ?? Date.now();
  if (cached && cached.configuredAt === sa.configuredAt.getTime() && cached.expiresAt - 5 * 60_000 > now) {
    return { ok: true, accessToken: cached.accessToken, email: sa.email };
  }
  try {
    const t = await serviceAccountToken({ key: sa.key }, options);
    cached = { configuredAt: sa.configuredAt.getTime(), accessToken: t.accessToken, expiresAt: now + Math.max(t.expiresInSeconds, 0) * 1000 };
    return { ok: true, accessToken: t.accessToken, email: sa.email };
  } catch {
    return { ok: false, error: "token_failed" };
  }
}
