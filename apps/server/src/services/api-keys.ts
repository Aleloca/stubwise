import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { apiKeyProjects, apiKeys, roles, users, type Db } from "@stubwise/db";
import { API_KEY_BASE_ROLE_PRESET } from "@stubwise/shared";
import { scopeProjectIds, visibleProjectIds } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import { generateApiKeyToken, hashServerKey } from "../routes/shared.js";

/**
 * Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026; invariante
 * `docs/invariants/api-keys.md`). Una chiave ha dietro un UTENTE DI SERVIZIO
 * (`users.is_api_key`): non fa login, non riceve notifiche, non è una persona.
 * Il segreto esce una volta, dalla creazione o dalla rigenerazione; in DB solo
 * il suo hash.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface ApiKeyRowsInput {
  name: string;
  allProjects: boolean;
  projectIds: readonly string[];
  projectRoleId: string;
  /** Null = nessun permesso d'istanza (l'utente di servizio prende `api_key_base`). */
  instanceRoleId: string | null;
  rateLimitPerMinute: number;
  expiresAt: Date | null;
  createdBy: string | null;
}

/** Il ruolo d'istanza che vale sull'utente di servizio: la scelta, o `api_key_base` per «nessuno». */
async function serviceInstanceRoleId(tx: Db | Tx, instanceRoleId: string | null): Promise<string> {
  if (instanceRoleId) return instanceRoleId;
  const [base] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, API_KEY_BASE_ROLE_PRESET));
  if (!base) throw new Error("ruolo api_key_base assente: migrazione 0259 non applicata");
  return base.id;
}

/**
 * Scrive l'utente di servizio, la riga della chiave e il suo perimetro, e
 * restituisce il segreto (l'unica volta). NESSUN controllo di permesso: li fa
 * chi chiama (le rotte). Va chiamata dentro una transazione.
 */
export async function insertApiKeyRows(tx: Db | Tx, input: ApiKeyRowsInput): Promise<{ id: string; token: string; serviceUserId: string }> {
  const [user] = await tx
    .insert(users)
    .values({
      email: `api-key-${randomUUID()}@api-key.stubwise.invalid`,
      // Non un hash: nessuna password lo verifica (e il login esclude `is_api_key`).
      passwordHash: "!api-key-no-login",
      role: "member",
      displayName: input.name,
      isApiKey: true,
      notifyPush: false,
      instanceRoleId: await serviceInstanceRoleId(tx, input.instanceRoleId),
    })
    .returning({ id: users.id });
  const token = generateApiKeyToken();
  const [key] = await tx
    .insert(apiKeys)
    .values({
      name: input.name,
      serviceUserId: user!.id,
      tokenHash: hashServerKey(token),
      allProjects: input.allProjects,
      projectRoleId: input.projectRoleId,
      instanceRoleId: input.instanceRoleId,
      rateLimitPerMinute: input.rateLimitPerMinute,
      expiresAt: input.expiresAt,
      createdByUserId: input.createdBy,
    })
    .returning({ id: apiKeys.id });
  if (!input.allProjects && input.projectIds.length > 0) {
    await tx.insert(apiKeyProjects).values([...new Set(input.projectIds)].map((projectId) => ({ apiKeyId: key!.id, projectId })));
  }
  return { id: key!.id, token, serviceUserId: user!.id };
}

/**
 * Gli utenti di servizio delle chiavi che chi guarda può NOMINARE (in
 * `GET /api/people`, perché storia e registro ne dicano il nome), revocate
 * comprese: con `api_keys.manage` tutte; altrimenti quelle «tutti» se chi
 * guarda vede almeno un progetto, e quelle col perimetro che incontra i suoi
 * progetti visibili.
 */
export async function visibleApiKeyUserIds(db: Db, viewer: Pick<SessionUser, "id" | "instancePermissions">): Promise<string[]> {
  if (viewer.instancePermissions.has("api_keys.manage")) {
    return (await db.select({ id: apiKeys.serviceUserId }).from(apiKeys)).map((r) => r.id);
  }
  const projectIds = await scopeProjectIds(db, await visibleProjectIds(db, viewer));
  if (projectIds.length === 0) return [];
  const all = await db.select({ id: apiKeys.serviceUserId }).from(apiKeys).where(eq(apiKeys.allProjects, true));
  const listed = await db
    .selectDistinct({ id: apiKeys.serviceUserId })
    .from(apiKeys)
    .innerJoin(apiKeyProjects, eq(apiKeyProjects.apiKeyId, apiKeys.id))
    .where(and(eq(apiKeys.allProjects, false), inArray(apiKeyProjects.projectId, [...projectIds])));
  return [...new Set([...all, ...listed].map((r) => r.id))];
}
