import { API_KEY_RATE_LIMIT_DEFAULT, API_KEY_RATE_LIMIT_MAX } from "@stubwise/shared";
import { forgetSecret, storeSecret } from "../admin/secrets";
import { canI, missingIn, nameOf, refuse as adminRefuse, roleById, roleMissingIn } from "../admin/common";
import type { AdminRefusal } from "../admin/types";
import { recordChange } from "../changelog/index";
import { gate, now, state, visibleProjectIds } from "../store";
import { forbidden, notFound, writer } from "../writer";
import { reauthRefusal } from "./common";
import type { ApiKeyRecord } from "./state";
import type { InstanceResult } from "./types";

// Le chiavi API (API pubbliche, fetta 1, Task 8; piano
// `docs/plans/2026-12-07-api-pubbliche-piano-1-chiavi.md`): una chiave di
// nessuno, con un perimetro (alcuni progetti o «tutti», anche futuri), un
// ruolo di progetto e un ruolo d'istanza separato. Il finto applica le regole
// del server:
// - gestire (vedere i dettagli, modificare, rigenerare, revocare) = la regola
//   della creazione su TUTTO il perimetro (`manageRefusal`): in ogni progetto
//   `project.settings.manage` e nessun permesso del ruolo che chi agisce non
//   ha; con «tutti», un ruolo d'istanza o un perimetro vuoto anche
//   `api_keys.manage` e l'anti-escalation d'istanza (Scelta 9);
// - il ruolo d'istanza di una chiave non contiene mai `instance.full_admin`
//   (Scelta 3: vedrebbe ogni progetto);
// - il segreto (`stw_key_…`) esce UNA volta, da creare e rigenerare, entrambe
//   con la riconferma; nessuna lettura lo riporta;
// - la revoca è morbida: la riga resta (la storia la nomina), fuori
//   dall'elenco salvo `includeRevoked`.
// Ogni chiave ha un utente di servizio (`serviceUserId`), che `listPeople`
// mostra con `isApiKey` a chi conosce la chiave: il registro ne dice il nome.

export { API_KEY_RATE_LIMIT_DEFAULT, API_KEY_RATE_LIMIT_MAX };
const NAME_MAX = 80;
const PROJECTS_MAX = 200;
const MANAGE = "api_keys.manage";
const PROJECT_MANAGE = "project.settings.manage";
const FULL_ADMIN = "instance.full_admin";

/** Una chiave come la legge chi la vede: mai il segreto. */
export interface ApiKeyView {
  id: string;
  name: string;
  allProjects: boolean;
  /** Solo i progetti che chi guarda vede; gli altri sono contati in `hiddenProjectCount`. */
  projects: { id: string; code: string; name: string }[];
  hiddenProjectCount: number;
  /**
   * `null`: una chiave REVOCATA il cui ruolo di progetto è stato eliminato
   * (una revocata non blocca l'eliminazione del ruolo; review della #194). La
   * riga dice «Deleted role».
   */
  projectRole: { id: string; name: string } | null;
  instanceRole: { id: string; name: string } | null;
  rateLimitPerMinute: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  serviceUserId: string;
  /** Chi guarda la può modificare, rigenerare, revocare (la regola su tutto il perimetro). */
  canManage: boolean;
}

export interface ApiKeyInput {
  name: string;
  allProjects: boolean;
  projectIds?: string[];
  projectRoleId: string;
  /** `null` (o assente) = nessun permesso d'istanza. */
  instanceRoleId?: string | null;
  rateLimitPerMinute?: number;
  expiresAt?: string | null;
}

export type ApiKeyPatch = Partial<ApiKeyInput>;

/** Ciò che decide chi gestisce una chiave: il suo perimetro e i suoi ruoli. */
type Scope = Pick<ApiKeyRecord, "allProjects" | "projectIds" | "projectRoleId" | "instanceRoleId">;

const keys = (): ApiKeyRecord[] => state.instance.apiKeys;

/** I progetti del perimetro: con «tutti» ogni progetto esistente, archiviati compresi. */
const perimeterOf = (k: Pick<Scope, "allProjects" | "projectIds">): string[] =>
  k.allProjects ? state.projects.map((p) => p.id) : [...new Set(k.projectIds)];

/**
 * Perché `me` non può gestire una chiave con questo perimetro e questi ruoli,
 * o `null`. È la regola di `canManageApiKey` del server.
 */
function manageRefusal(me: string, k: Scope): AdminRefusal | null {
  const needsInstance = k.allProjects || k.instanceRoleId !== null || k.projectIds.length === 0;
  if (needsInstance && !canI(me, MANAGE)) return adminRefuse.forbidden();
  const perimeter = perimeterOf(k);
  if (perimeter.some((p) => !canI(me, PROJECT_MANAGE, p))) return adminRefuse.forbidden();
  const missing: string[] = [];
  const role = roleById(k.projectRoleId);
  if (role && perimeter.length > 0) missing.push(...roleMissingIn(me, perimeter, role));
  const instanceRole = k.instanceRoleId ? roleById(k.instanceRoleId) : undefined;
  if (instanceRole) missing.push(...missingIn(me, "instance", instanceRole.permissions));
  return missing.length > 0 ? { ok: false, error: "escalation", missing: [...new Set(missing)] } : null;
}

/** Chi guarda vede la chiave: con `api_keys.manage` tutte, se no «tutti» o un perimetro che tocca un progetto dove gestisce le impostazioni. */
function sees(me: string, k: ApiKeyRecord): boolean {
  if (canI(me, MANAGE)) return true;
  if (k.allProjects) return state.projects.some((p) => canI(me, PROJECT_MANAGE, p.id));
  return k.projectIds.some((p) => canI(me, PROJECT_MANAGE, p));
}

function viewOf(me: string, k: ApiKeyRecord): ApiKeyView {
  const visible = visibleProjectIds(me);
  const listed = k.allProjects ? [] : k.projectIds;
  const projects = listed
    .map((id) => state.projects.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => !!p && visible.has(p.id))
    .map((p) => ({ id: p.id, code: p.code, name: p.name }));
  const role = roleById(k.projectRoleId);
  const instanceRole = k.instanceRoleId ? roleById(k.instanceRoleId) : undefined;
  return {
    id: k.id,
    name: k.name,
    allProjects: k.allProjects,
    projects,
    hiddenProjectCount: listed.length - projects.length,
    projectRole: role ? { id: role.id, name: role.name } : null,
    instanceRole: instanceRole ? { id: instanceRole.id, name: instanceRole.name } : null,
    rateLimitPerMinute: k.rateLimitPerMinute,
    expiresAt: k.expiresAt,
    lastUsedAt: k.lastUsedAt,
    revokedAt: k.revokedAt,
    createdAt: k.createdAt,
    createdBy: k.createdById ? { id: k.createdById, name: nameOf(k.createdById) ?? "" } : null,
    serviceUserId: k.serviceUserId,
    canManage: k.revokedAt === null && manageRefusal(me, k) === null,
  };
}

/** Il motivo di un input che non va, o `null`. `projectIds` nuovi: solo progetti aperti che chi agisce vede. */
function invalidOf(me: string, input: ApiKeyPatch, before?: ApiKeyRecord): string | null {
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 1 || name.length > NAME_MAX) return "name";
  }
  if (input.rateLimitPerMinute !== undefined) {
    const n = input.rateLimitPerMinute;
    if (!Number.isInteger(n) || n < 1 || n > API_KEY_RATE_LIMIT_MAX) return "rate_limit";
  }
  if (input.expiresAt !== undefined && input.expiresAt !== null) {
    const at = Date.parse(input.expiresAt);
    if (Number.isNaN(at) || at <= Date.parse(now())) return "invalid_expiry";
  }
  if (input.projectRoleId !== undefined && roleById(input.projectRoleId)?.scope !== "project")
    return "invalid_role_scope";
  if (input.instanceRoleId) {
    const role = roleById(input.instanceRoleId);
    if (role?.scope !== "instance") return "invalid_role_scope";
    if (role.permissions.includes(FULL_ADMIN)) return "full_admin_not_allowed";
  }
  if (input.projectIds !== undefined) {
    if (input.projectIds.length > PROJECTS_MAX) return "projects";
    const visible = visibleProjectIds(me);
    const kept = new Set(before?.projectIds ?? []);
    if (input.projectIds.some((p) => !kept.has(p) && !visible.has(p))) return "projects";
  }
  return null;
}

const objectOf = (k: ApiKeyRecord) => ({ type: "api_key", id: k.id, label: k.name });

const paramsOf = (k: ApiKeyRecord) => ({
  allProjects: String(k.allProjects),
  projects: String(k.allProjects ? 0 : k.projectIds.length),
  projectRole: roleById(k.projectRoleId)?.name ?? "",
  rateLimitPerMinute: String(k.rateLimitPerMinute),
});

type Verb = "created" | "updated" | "regenerated" | "revoked";

/** La voce d'istanza e, per una chiave a elenco, una di progetto in ogni progetto toccato. Mai il segreto. */
function record(me: string, verb: Verb, k: ApiKeyRecord, alsoProjects: readonly string[] = []): void {
  recordChange({ kind: `api_key.${verb}`, actorId: me, projectId: null, object: objectOf(k), params: paramsOf(k) });
  const projects = new Set([...(k.allProjects ? [] : k.projectIds), ...alsoProjects]);
  for (const projectId of projects) {
    if (!state.projects.some((p) => p.id === projectId)) continue;
    recordChange({
      kind: `project.api_key_${verb}`,
      actorId: me,
      projectId,
      object: objectOf(k),
      params: paramsOf(k),
    });
  }
}

// --- letture -------------------------------------------------------------------

/** Le chiavi che chi guarda vede, le più recenti prima; le revocate solo con `includeRevoked`. */
export async function listApiKeys(opts: { includeRevoked?: boolean } = {}): Promise<ApiKeyView[]> {
  const me = await gate("instance.listApiKeys");
  return listFor(me, opts);
}

function listFor(me: string, opts: { includeRevoked?: boolean; projectId?: string }): ApiKeyView[] {
  return keys()
    .filter((k) => opts.includeRevoked || k.revokedAt === null)
    .filter((k) => sees(me, k))
    .filter((k) => !opts.projectId || k.allProjects || k.projectIds.includes(opts.projectId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((k) => viewOf(me, k));
}

/** Una chiave; `not_found` se chi guarda non la vede. */
export async function getApiKey(id: string): Promise<ApiKeyView> {
  const me = await gate("instance.getApiKey");
  const k = keys().find((x) => x.id === id);
  if (!k || !sees(me, k)) throw notFound();
  return viewOf(me, k);
}

/** Le chiavi di un progetto (anche quelle su «tutti»): per chi gestisce le impostazioni del progetto. */
export async function listProjectApiKeysAs(
  me: string,
  projectId: string,
  opts: { includeRevoked?: boolean } = {},
): Promise<ApiKeyView[]> {
  if (!canI(me, PROJECT_MANAGE, projectId)) throw forbidden();
  return listFor(me, { ...opts, projectId });
}

// --- scritture -----------------------------------------------------------------

let counter = 0;

/** Una chiave nuova, con la riconferma: la vista più `token`, l'UNICA volta che esce. */
export async function createApiKey(
  input: ApiKeyInput,
): Promise<InstanceResult<{ key: ApiKeyView; token: string }>> {
  const me = await writer("instance.createApiKey");
  const bad = invalidOf(me, input);
  if (bad) return adminRefuse.invalid(bad);
  const scope: Scope = {
    allProjects: input.allProjects,
    projectIds: input.allProjects ? [] : [...new Set(input.projectIds ?? [])],
    projectRoleId: input.projectRoleId,
    instanceRoleId: input.instanceRoleId ?? null,
  };
  if (!scope.allProjects && scope.projectIds.length === 0) return adminRefuse.invalid("empty_perimeter");
  const refusal = manageRefusal(me, scope);
  if (refusal) return refusal;
  const reauth = reauthRefusal(me, "instance.createApiKey");
  if (reauth) return reauth;
  const n = ++counter;
  const id = `key-${n}-${Date.parse(now())}`;
  const secret = storeSecret("api_key", id);
  const k: ApiKeyRecord = {
    id,
    name: input.name.trim(),
    serviceUserId: `p-key-${n}-${Date.parse(now())}`,
    ...scope,
    rateLimitPerMinute: input.rateLimitPerMinute ?? API_KEY_RATE_LIMIT_DEFAULT,
    expiresAt: input.expiresAt ?? null,
    lastUsedAt: null,
    revokedAt: null,
    createdById: me,
    createdAt: now(),
    secretId: secret.id,
  };
  keys().push(k);
  record(me, "created", k);
  return { ok: true, key: viewOf(me, k), token: secret.value };
}

/** La chiave che chi agisce gestisce, o il rifiuto: `not_found` se non la vede, `forbidden`/`escalation` se non la gestisce, `revoked` se è revocata. */
function managed(me: string, id: string): ApiKeyRecord | AdminRefusal {
  const k = keys().find((x) => x.id === id);
  if (!k || !sees(me, k)) return adminRefuse.notFound();
  const refusal = manageRefusal(me, k);
  if (refusal) return refusal;
  if (k.revokedAt !== null) return adminRefuse.invalid("revoked");
  return k;
}

/** Un segreto nuovo, con la riconferma: il vecchio smette subito; id e utente di servizio restano. */
export async function regenerateApiKey(
  id: string,
): Promise<InstanceResult<{ key: ApiKeyView; token: string }>> {
  const me = await writer("instance.regenerateApiKey");
  const k = managed(me, id);
  if ("ok" in k) return k;
  const reauth = reauthRefusal(me, "instance.regenerateApiKey");
  if (reauth) return reauth;
  if (k.secretId) forgetSecret(k.secretId);
  const secret = storeSecret("api_key", k.id);
  k.secretId = secret.id;
  record(me, "regenerated", k);
  return { ok: true, key: viewOf(me, k), token: secret.value };
}

/** Cambia nome, perimetro, ruoli, tetto, scadenza: la regola vale sul perimetro VECCHIO e su quello NUOVO. */
export async function updateApiKey(id: string, patch: ApiKeyPatch): Promise<InstanceResult<{ key: ApiKeyView }>> {
  const me = await writer("instance.updateApiKey");
  const k = managed(me, id);
  if ("ok" in k) return k;
  const bad = invalidOf(me, patch, k);
  if (bad) return adminRefuse.invalid(bad);
  const allProjects = patch.allProjects ?? k.allProjects;
  const next: Scope = {
    allProjects,
    projectIds: allProjects ? [] : [...new Set(patch.projectIds ?? k.projectIds)],
    projectRoleId: patch.projectRoleId ?? k.projectRoleId,
    instanceRoleId: patch.instanceRoleId !== undefined ? patch.instanceRoleId : k.instanceRoleId,
  };
  if (!next.allProjects && next.projectIds.length === 0) return adminRefuse.invalid("empty_perimeter");
  const refusal = manageRefusal(me, next);
  if (refusal) return refusal;
  const oldProjects = k.allProjects ? [] : k.projectIds;
  Object.assign(k, next, {
    name: patch.name !== undefined ? patch.name.trim() : k.name,
    rateLimitPerMinute: patch.rateLimitPerMinute ?? k.rateLimitPerMinute,
    expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : k.expiresAt,
  });
  record(me, "updated", k, oldProjects);
  return { ok: true, key: viewOf(me, k) };
}

/** Revoca: la chiave smette alla richiesta dopo; la riga resta, l'utente di servizio è disattivato. */
export async function revokeApiKey(id: string): Promise<InstanceResult> {
  const me = await writer("instance.revokeApiKey");
  const k = managed(me, id);
  if ("ok" in k) return k;
  k.revokedAt = now();
  if (k.secretId) forgetSecret(k.secretId);
  k.secretId = null;
  record(me, "revoked", k);
  return { ok: true };
}

/**
 * La chiave che `me` gestisce adesso (viva, vista, e la regola della creazione
 * su TUTTO il perimetro), o `null`. Per i webhook (fetta 3): chi non gestisce
 * la chiave, anche se la vede in sola lettura, non ne vede i webhook (404).
 */
export function managedApiKey(me: string, keyId: string): ApiKeyRecord | null {
  const k = keys().find((x) => x.id === keyId);
  if (!k || k.revokedAt !== null || !sees(me, k) || manageRefusal(me, k)) return null;
  return k;
}

// --- l'utente di servizio fra le persone ----------------------------------------

/**
 * Gli utenti di servizio che chi guarda «conosce», con il nome della chiave
 * (come `visibleApiKeyUserIds` del server): tutti con `api_keys.manage`,
 * altrimenti quelli delle chiavi (revocate comprese) su «tutti» se vede un
 * progetto, o col perimetro che incontra i suoi progetti visibili.
 */
export function knownApiKeyUsers(me: string): { id: string; name: string; revoked: boolean }[] {
  const visible = visibleProjectIds(me);
  return keys()
    .filter(
      (k) =>
        canI(me, MANAGE) ||
        (k.allProjects ? visible.size > 0 : k.projectIds.some((p) => visible.has(p))),
    )
    .map((k) => ({ id: k.serviceUserId, name: k.name, revoked: k.revokedAt !== null }));
}
