import { createPrivateKey, createSign } from "node:crypto";
import { z } from "zod";
import { GoogleApiError } from "./errors.js";
import { requestGoogle, type GoogleClientOptions } from "./fetch.js";
import { GOOGLE_TOKEN_ENDPOINT, toTokens, type GoogleTokens } from "./oauth.js";

/**
 * Il service account Google DELL'ISTANZA (sviluppo prodotti, fetta 5, D1/D6):
 * crea e legge le cartelle dei traguardi in un Drive condiviso di cui è
 * membro. Si autentica da sé (JWT RS256, grant `jwt-bearer`), senza la casella
 * di nessuno.
 *
 * - **Mai la delega a livello di dominio (D6).** Il JWT non porta MAI il
 *   claim `sub`: il service account agisce solo come sé stesso, e vede solo i
 *   Drive condivisi in cui qualcuno lo ha aggiunto. Un test sul sorgente lo
 *   tiene.
 * - **Lo scope è `drive` (S1)**: la madre l'ha creata una persona, non l'app,
 *   e `drive.file` non crea dentro una cartella che l'app non ha creato. Il
 *   confine è l'appartenenza al Drive condiviso.
 * - **La chiave privata non esce mai**: né negli errori (che portano solo un
 *   codice), né nei log.
 */
export const SERVICE_ACCOUNT_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

/** La chiave JSON di un service account, quel che serve: email e chiave privata. */
export interface ServiceAccountKey {
  clientEmail: string;
  privateKey: string;
  projectId: string | null;
}

export type ServiceAccountKeyError = "invalid_json" | "not_service_account" | "missing_fields" | "invalid_private_key";

const keySchema = z.object({
  type: z.string(),
  client_email: z.string().optional(),
  private_key: z.string().optional(),
  project_id: z.string().optional(),
});

/**
 * Legge la chiave JSON scaricata dalla Google Cloud Console. Un errore è un
 * codice: il contenuto della chiave non finisce mai in un messaggio.
 */
export function parseServiceAccountKey(json: string): { ok: true; key: ServiceAccountKey } | { ok: false; error: ServiceAccountKeyError } {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  const parsed = keySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "invalid_json" };
  if (parsed.data.type !== "service_account") return { ok: false, error: "not_service_account" };
  const clientEmail = parsed.data.client_email?.trim() ?? "";
  const privateKey = parsed.data.private_key ?? "";
  if (!clientEmail || !privateKey) return { ok: false, error: "missing_fields" };
  try {
    if (createPrivateKey(privateKey).asymmetricKeyType !== "rsa") return { ok: false, error: "invalid_private_key" };
  } catch {
    return { ok: false, error: "invalid_private_key" };
  }
  return { ok: true, key: { clientEmail, privateKey, projectId: parsed.data.project_id ?? null } };
}

const b64url = (input: string | Buffer) => Buffer.from(input).toString("base64url");

/**
 * L'asserzione firmata del grant `jwt-bearer`: `iss` è l'email del service
 * account, `aud` l'endpoint dei token, un'ora di validità. Nessun `sub` (D6).
 */
export function serviceAccountAssertion(key: ServiceAccountKey, scopes: readonly string[], now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: key.clientEmail, scope: scopes.join(" "), aud: GOOGLE_TOKEN_ENDPOINT, iat, exp: iat + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${b64url(signer.sign(key.privateKey))}`;
}

/**
 * Un access token per il service account. Un errore di Google arriva come
 * `GoogleApiError` col suo codice; la chiave e l'asserzione non ci sono.
 */
export async function serviceAccountToken(
  input: { key: ServiceAccountKey; scopes?: readonly string[]; now?: Date },
  options: GoogleClientOptions = {},
): Promise<GoogleTokens> {
  const api = "oauth.token.jwt_bearer";
  let assertion: string;
  try {
    assertion = serviceAccountAssertion(input.key, input.scopes ?? [SERVICE_ACCOUNT_DRIVE_SCOPE], input.now);
  } catch {
    throw new GoogleApiError({ api, status: 0, code: "invalid_private_key", reason: "la chiave del service account non firma" });
  }
  const payload = await requestGoogle(
    {
      api,
      url: GOOGLE_TOKEN_ENDPOINT,
      method: "POST",
      form: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion },
    },
    options,
  );
  return toTokens(api, payload);
}
