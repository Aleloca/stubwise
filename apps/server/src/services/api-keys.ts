import { randomUUID } from "node:crypto";
import { and, asc, eq, exists, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { apiKeyProjects, apiKeys, projects, roles, users, type Db } from "@stubwise/db";
import { API_KEY_BASE_ROLE_PRESET, type ApiKeyView, type CreateApiKeyBody, type UpdateApiKeyInput } from "@stubwise/shared";
import { projectIdsWithPermission, projectPermissionsMap, scopeProjectIds, visibleProjectIds } from "../auth/access.js";
import { recordChange } from "./change-log.js";
import { personName } from "./people.js";
import { assertNoEscalation, RoleRuleError } from "./roles.js";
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

// ── Il servizio delle rotte (Task 6) ─────────────────────────────────────

/** Chi agisce: la sessione della persona (le rotte di scrittura vogliono la riconferma o il permesso). */
type ApiKeyActor = Pick<SessionUser, "id" | "email" | "instancePermissions">;

/** I permessi e il nome di un ruolo, letti e bloccati `FOR SHARE` (non cambia fino al commit). */
async function roleFor(tx: Db | Tx, roleId: string, scope: "project" | "instance"): Promise<{ id: string; name: string; permissions: string[] }> {
  const [role] = await tx
    .select({ id: roles.id, name: roles.name, scope: roles.scope, permissions: roles.permissions, presetKey: roles.presetKey })
    .from(roles)
    .where(eq(roles.id, roleId))
    .for("share");
  if (!role) throw new RoleRuleError(404, "role_not_found", "Role not found");
  // `api_key_base` non si sceglie: è il «nessuno» (null), già dato dal servizio.
  if (role.scope !== scope || role.presetKey === API_KEY_BASE_ROLE_PRESET) {
    throw new RoleRuleError(400, "invalid_role_scope", `Not a${scope === "instance" ? "n instance" : " project"} role`);
  }
  return role;
}

/** Il perimetro di una chiave, come lo decide la regola: «tutti» = ogni progetto ESISTENTE, archiviati compresi. */
async function perimeterProjectIds(db: Db | Tx, perimeter: { allProjects: boolean; projectIds: readonly string[] }): Promise<string[]> {
  if (perimeter.allProjects) return (await db.select({ id: projects.id }).from(projects)).map((r) => r.id);
  return [...new Set(perimeter.projectIds)];
}

interface Grant {
  allProjects: boolean;
  projectIds: readonly string[];
  projectRolePermissions: readonly string[];
  /** Null = nessun ruolo d'istanza. */
  instanceRolePermissions: readonly string[] | null;
}

/**
 * LA regola di creazione e gestione (design, «Chi crea e gestisce»): lancia
 * 403 `forbidden` o `escalation`. Con «tutti», un ruolo d'istanza o un
 * perimetro vuoto serve `api_keys.manage` e la non-escalation d'istanza;
 * sempre, in OGNI progetto del perimetro (archiviati compresi),
 * `project.settings.manage` e i permessi del ruolo di progetto. Un full admin passa.
 */
async function assertCanGrant(db: Db | Tx, actor: ApiKeyActor, grant: Grant): Promise<void> {
  if (actor.instancePermissions.has("instance.full_admin")) return;
  const ids = await perimeterProjectIds(db, grant);
  if (grant.allProjects || grant.instanceRolePermissions !== null || ids.length === 0) {
    if (!actor.instancePermissions.has("api_keys.manage")) throw new RoleRuleError(403, "forbidden", "Missing permission api_keys.manage");
    if (grant.instanceRolePermissions !== null) assertNoEscalation(actor, grant.instanceRolePermissions);
  }
  if (ids.length === 0) return;
  const held = await projectPermissionsMap(db as Db, actor, { includeArchived: true });
  for (const projectId of ids) {
    const there = new Set<string>(held[projectId] ?? []);
    if (!there.has("project.settings.manage")) throw new RoleRuleError(403, "forbidden", "Missing permission project.settings.manage");
  }
  for (const projectId of ids) assertNoEscalation(actor, grant.projectRolePermissions, new Set<string>(held[projectId] ?? []));
}

interface KeyRow {
  id: string;
  name: string;
  allProjects: boolean;
  /** Null solo su una revocata il cui ruolo è stato eliminato. */
  projectRoleId: string | null;
  instanceRoleId: string | null;
  rateLimitPerMinute: number;
  expiresAt: Date | null;
  revokedAt: Date | null;
  serviceUserId: string;
}

async function keyRow(db: Db | Tx, id: string, opts: { lock?: boolean } = {}): Promise<KeyRow | null> {
  const q = db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      allProjects: apiKeys.allProjects,
      projectRoleId: apiKeys.projectRoleId,
      instanceRoleId: apiKeys.instanceRoleId,
      rateLimitPerMinute: apiKeys.rateLimitPerMinute,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      serviceUserId: apiKeys.serviceUserId,
    })
    .from(apiKeys)
    .where(eq(apiKeys.id, id));
  const [row] = opts.lock ? await q.for("update") : await q;
  return row ?? null;
}

async function keyProjectIds(db: Db | Tx, keyId: string): Promise<string[]> {
  return (await db.select({ id: apiKeyProjects.projectId }).from(apiKeyProjects).where(eq(apiKeyProjects.apiKeyId, keyId))).map((r) => r.id);
}

async function grantOf(db: Db | Tx, key: KeyRow): Promise<Grant> {
  const [projectRole] = key.projectRoleId ? await db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.id, key.projectRoleId)) : [];
  const instanceRole = key.instanceRoleId
    ? (await db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.id, key.instanceRoleId)))[0]
    : undefined;
  return {
    allProjects: key.allProjects,
    projectIds: key.allProjects ? [] : await keyProjectIds(db, key.id),
    projectRolePermissions: projectRole?.permissions ?? [],
    instanceRolePermissions: key.instanceRoleId ? (instanceRole?.permissions ?? []) : null,
  };
}

/**
 * Chi agisce può gestire la chiave (vedere i dettagli da gestore, modificare,
 * rigenerare, revocare, i webhook della fetta 3): la regola della creazione su
 * TUTTO il perimetro. Falso per una chiave che non esiste.
 */
export async function canManageApiKey(db: Db, actor: Pick<SessionUser, "id" | "instancePermissions">, keyId: string): Promise<boolean> {
  const key = await keyRow(db, keyId);
  if (!key) return false;
  try {
    await assertCanGrant(db, { ...actor, email: "" }, await grantOf(db, key));
    return true;
  } catch (error) {
    if (error instanceof RoleRuleError) return false;
    throw error;
  }
}

/** Il ruolo d'istanza che vale sull'utente di servizio, nella stessa transazione della scelta. */
export async function setServiceUserRole(tx: Db | Tx, serviceUserId: string, instanceRoleId: string | null): Promise<void> {
  await tx.update(users).set({ instanceRoleId: await serviceInstanceRoleId(tx, instanceRoleId) }).where(eq(users.id, serviceUserId));
}

/** Le chiavi che chi guarda vede, nella WHERE: tutte con `api_keys.manage`, altrimenti quelle che toccano un progetto che gestisce. */
async function visibleKeysCondition(db: Db, viewer: Pick<SessionUser, "id" | "instancePermissions">): Promise<SQL | undefined> {
  if (viewer.instancePermissions.has("api_keys.manage")) return undefined;
  const managed = await scopeProjectIds(db, await projectIdsWithPermission(db, viewer, "project.settings.manage"));
  if (managed.length === 0) return sql`false`;
  return or(
    eq(apiKeys.allProjects, true),
    exists(db.select({ one: sql`1` }).from(apiKeyProjects).where(and(eq(apiKeyProjects.apiKeyId, apiKeys.id), inArray(apiKeyProjects.projectId, managed)))),
  );
}

export async function listApiKeys(
  db: Db,
  viewer: Pick<SessionUser, "id" | "instancePermissions">,
  opts: { revoked?: "include"; projectId?: string; id?: string } = {},
): Promise<ApiKeyView[]> {
  const projectRole = alias(roles, "ak_project_role");
  const instanceRole = alias(roles, "ak_instance_role");
  const creator = alias(users, "ak_creator");
  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      allProjects: apiKeys.allProjects,
      projectRoleId: projectRole.id,
      projectRoleName: projectRole.name,
      instanceRoleId: instanceRole.id,
      instanceRoleName: instanceRole.name,
      rateLimitPerMinute: apiKeys.rateLimitPerMinute,
      expiresAt: apiKeys.expiresAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
      createdAt: apiKeys.createdAt,
      creatorId: creator.id,
      creatorEmail: creator.email,
      creatorName: creator.displayName,
      serviceUserId: apiKeys.serviceUserId,
    })
    .from(apiKeys)
    .leftJoin(projectRole, eq(projectRole.id, apiKeys.projectRoleId))
    .leftJoin(instanceRole, eq(instanceRole.id, apiKeys.instanceRoleId))
    .leftJoin(creator, eq(creator.id, apiKeys.createdByUserId))
    .where(
      and(
        await visibleKeysCondition(db, viewer),
        opts.revoked === "include" ? undefined : isNull(apiKeys.revokedAt),
        opts.id ? eq(apiKeys.id, opts.id) : undefined,
        opts.projectId
          ? or(
              eq(apiKeys.allProjects, true),
              exists(db.select({ one: sql`1` }).from(apiKeyProjects).where(and(eq(apiKeyProjects.apiKeyId, apiKeys.id), eq(apiKeyProjects.projectId, opts.projectId)))),
            )
          : undefined,
      ),
    )
    .orderBy(asc(sql`lower(${apiKeys.name})`), asc(apiKeys.createdAt));
  if (rows.length === 0) return [];
  const perimeter = await db
    .select({ keyId: apiKeyProjects.apiKeyId, id: projects.id, code: projects.code, name: projects.name })
    .from(apiKeyProjects)
    .innerJoin(projects, eq(projects.id, apiKeyProjects.projectId))
    .where(inArray(apiKeyProjects.apiKeyId, rows.map((r) => r.id)))
    .orderBy(asc(projects.name));
  const visible = new Set(await scopeProjectIds(db, await visibleProjectIds(db, viewer)));
  const views: ApiKeyView[] = [];
  for (const r of rows) {
    const mine = perimeter.filter((p) => p.keyId === r.id);
    const shown = mine.filter((p) => visible.has(p.id));
    views.push({
      id: r.id,
      name: r.name,
      allProjects: r.allProjects,
      projects: shown.map((p) => ({ id: p.id, code: p.code, name: p.name })),
      hiddenProjectCount: mine.length - shown.length,
      projectRole: r.projectRoleId && r.projectRoleName !== null ? { id: r.projectRoleId, name: r.projectRoleName } : null,
      instanceRole: r.instanceRoleId && r.instanceRoleName !== null ? { id: r.instanceRoleId, name: r.instanceRoleName } : null,
      rateLimitPerMinute: r.rateLimitPerMinute,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.creatorId && r.creatorEmail ? { id: r.creatorId, name: personName({ email: r.creatorEmail, displayName: r.creatorName }) } : null,
      serviceUserId: r.serviceUserId,
      canManage: await canManageApiKey(db, viewer, r.id),
    });
  }
  return views;
}

/** Una chiave che chi guarda vede (anche revocata); `null` = invisibile o inesistente (404). */
export async function getApiKey(db: Db, viewer: Pick<SessionUser, "id" | "instancePermissions">, id: string): Promise<ApiKeyView | null> {
  const [view] = await listApiKeys(db, viewer, { revoked: "include", id });
  return view ?? null;
}

/** I params delle voci del registro: il perimetro e il tetto, MAI il segreto né l'hash. */
function logParams(key: { allProjects: boolean; projects: number; projectRole: string; rateLimitPerMinute: number }): Record<string, string> {
  return { allProjects: String(key.allProjects), projects: String(key.projects), projectRole: key.projectRole, rateLimitPerMinute: String(key.rateLimitPerMinute) };
}

/** La voce d'istanza e, per una chiave a elenco, una voce in ogni progetto di `projectIds`. */
async function recordKeyChange(
  tx: Tx,
  actor: ApiKeyActor,
  kind: "created" | "updated" | "regenerated" | "revoked",
  key: { id: string; name: string },
  projectIds: readonly string[],
  params?: Record<string, string>,
): Promise<void> {
  const object = { type: "api_key", id: key.id, label: key.name };
  await recordChange(tx, { type: `api_key.${kind}`, actor, projectId: null, data: { object, ...(params ? { params } : {}) } });
  for (const projectId of projectIds) {
    await recordChange(tx, { type: `project.api_key_${kind}`, actor, projectId, data: { object, ...(params ? { params } : {}) } });
  }
}

function assertExpiry(expiresAt: string | null | undefined): Date | null {
  if (!expiresAt) return null;
  const at = new Date(expiresAt);
  if (at.getTime() <= Date.now()) throw new RoleRuleError(400, "invalid_expiry", "The expiry must be in the future");
  return at;
}

/** I progetti scelti per un perimetro a elenco: APERTI e visibili a chi agisce (404 `not_found` altrimenti). */
async function assertChoosableProjects(db: Db | Tx, actor: Pick<SessionUser, "id" | "instancePermissions">, projectIds: readonly string[]): Promise<void> {
  const open = new Set(await scopeProjectIds(db as Db, await visibleProjectIds(db as Db, actor)));
  if (projectIds.some((id) => !open.has(id))) throw new RoleRuleError(404, "not_found", "Project not found");
}

export async function createApiKey(db: Db, actor: ApiKeyActor, body: CreateApiKeyBody): Promise<{ key: ApiKeyView; token: string }> {
  const projectIds = body.allProjects ? [] : [...new Set(body.projectIds)];
  if (!body.allProjects && projectIds.length === 0) throw new RoleRuleError(400, "empty_perimeter", "Choose at least one project, or all projects");
  const expiresAt = assertExpiry(body.expiresAt);
  const created = await db.transaction(async (tx) => {
    const projectRole = await roleFor(tx, body.projectRoleId, "project");
    const instanceRole = body.instanceRoleId ? await roleFor(tx, body.instanceRoleId, "instance") : null;
    if (instanceRole?.permissions.includes("instance.full_admin")) {
      throw new RoleRuleError(400, "full_admin_not_allowed", "An API key cannot be an instance administrator");
    }
    await assertChoosableProjects(tx, actor, projectIds);
    await assertCanGrant(tx, actor, {
      allProjects: body.allProjects,
      projectIds,
      projectRolePermissions: projectRole.permissions,
      instanceRolePermissions: instanceRole ? instanceRole.permissions : null,
    });
    const rows = await insertApiKeyRows(tx, {
      name: body.name,
      allProjects: body.allProjects,
      projectIds,
      projectRoleId: projectRole.id,
      instanceRoleId: instanceRole?.id ?? null,
      rateLimitPerMinute: body.rateLimitPerMinute,
      expiresAt,
      createdBy: actor.id,
    });
    await recordKeyChange(tx, actor, "created", { id: rows.id, name: body.name }, projectIds, logParams({ allProjects: body.allProjects, projects: projectIds.length, projectRole: projectRole.name, rateLimitPerMinute: body.rateLimitPerMinute }));
    return rows;
  });
  return { key: (await getApiKey(db, actor, created.id))!, token: created.token };
}

/** La chiave da gestire, bloccata: invisibile → 404, non gestibile → 403 (la regola), revocata → 409. */
async function managedKey(tx: Tx, actor: ApiKeyActor, id: string): Promise<KeyRow> {
  const key = await keyRow(tx, id, { lock: true });
  if (!key || !(await getApiKey(tx as unknown as Db, actor, id))) throw new RoleRuleError(404, "not_found", "API key not found");
  await assertCanGrant(tx, actor, await grantOf(tx, key));
  if (key.revokedAt) throw new RoleRuleError(409, "revoked", "The API key is revoked");
  return key;
}

export async function updateApiKey(db: Db, actor: ApiKeyActor, id: string, patch: UpdateApiKeyInput): Promise<ApiKeyView> {
  await db.transaction(async (tx) => {
    const key = await managedKey(tx, actor, id);
    const before = await grantOf(tx, key);
    const allProjects = patch.allProjects ?? key.allProjects;
    const projectIds = allProjects ? [] : patch.projectIds !== undefined ? [...new Set(patch.projectIds)] : [...before.projectIds];
    if (!allProjects && projectIds.length === 0) throw new RoleRuleError(400, "empty_perimeter", "Choose at least one project, or all projects");
    // `managedKey` ha già escluso le revocate: una chiave viva ha il suo ruolo (CHECK `api_keys_live_role_chk`).
    const projectRole = await roleFor(tx, patch.projectRoleId ?? key.projectRoleId!, "project");
    const instanceRoleId = patch.instanceRoleId !== undefined ? patch.instanceRoleId : key.instanceRoleId;
    const instanceRole = instanceRoleId ? await roleFor(tx, instanceRoleId, "instance") : null;
    if (instanceRole?.permissions.includes("instance.full_admin")) {
      throw new RoleRuleError(400, "full_admin_not_allowed", "An API key cannot be an instance administrator");
    }
    const expiresAt = patch.expiresAt !== undefined ? assertExpiry(patch.expiresAt) : key.expiresAt;
    // I progetti AGGIUNTI si scelgono fra quelli aperti e visibili; quelli che restano no (un archiviato resta).
    await assertChoosableProjects(tx, actor, projectIds.filter((p) => !before.projectIds.includes(p)));
    // La regola sul perimetro NUOVO (quella sul vecchio l'ha già fatta `managedKey`).
    await assertCanGrant(tx, actor, { allProjects, projectIds, projectRolePermissions: projectRole.permissions, instanceRolePermissions: instanceRole ? instanceRole.permissions : null });
    const name = patch.name ?? key.name;
    const rateLimitPerMinute = patch.rateLimitPerMinute ?? key.rateLimitPerMinute;
    await tx
      .update(apiKeys)
      .set({ name, allProjects, projectRoleId: projectRole.id, instanceRoleId: instanceRole?.id ?? null, rateLimitPerMinute, expiresAt })
      .where(eq(apiKeys.id, id));
    await tx.delete(apiKeyProjects).where(eq(apiKeyProjects.apiKeyId, id));
    if (projectIds.length > 0) await tx.insert(apiKeyProjects).values(projectIds.map((projectId) => ({ apiKeyId: id, projectId })));
    // Il nome nella storia e nel registro è quello dell'utente di servizio.
    await tx.update(users).set({ displayName: name }).where(eq(users.id, key.serviceUserId));
    await setServiceUserRole(tx, key.serviceUserId, instanceRole?.id ?? null);
    const touched = [...new Set([...before.projectIds, ...projectIds])];
    await recordKeyChange(tx, actor, "updated", { id, name }, touched, logParams({ allProjects, projects: projectIds.length, projectRole: projectRole.name, rateLimitPerMinute }));
  });
  return (await getApiKey(db, actor, id))!;
}

export async function regenerateApiKey(db: Db, actor: ApiKeyActor, id: string): Promise<{ key: ApiKeyView; token: string }> {
  const token = generateApiKeyToken();
  await db.transaction(async (tx) => {
    const key = await managedKey(tx, actor, id);
    await tx.update(apiKeys).set({ tokenHash: hashServerKey(token) }).where(eq(apiKeys.id, id));
    await recordKeyChange(tx, actor, "regenerated", key, key.allProjects ? [] : await keyProjectIds(tx, id));
  });
  return { key: (await getApiKey(db, actor, id))!, token };
}

/** Revoca: vale dalla richiesta dopo. La riga e l'utente di servizio restano (la storia); una già revocata non cambia. */
export async function revokeApiKey(db: Db, actor: ApiKeyActor, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const key = await keyRow(tx, id, { lock: true });
    if (key?.revokedAt) {
      if (!(await getApiKey(tx as unknown as Db, actor, id))) throw new RoleRuleError(404, "not_found", "API key not found");
      return;
    }
    await managedKey(tx, actor, id);
    const now = new Date();
    await tx.update(apiKeys).set({ revokedAt: now }).where(eq(apiKeys.id, id));
    await tx.update(users).set({ deactivatedAt: now, deactivatedByUserId: actor.id }).where(eq(users.id, key!.serviceUserId));
    // L'utente di servizio torna al ruolo vuoto: una chiave revocata non tiene in ostaggio un ruolo d'istanza (review della #194).
    await setServiceUserRole(tx, key!.serviceUserId, null);
    await recordKeyChange(tx, actor, "revoked", key!, key!.allProjects ? [] : await keyProjectIds(tx, id));
  });
}
