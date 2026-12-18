import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { projectAccess, projectAccessRowCounts, projectTaskTypes, roles, userIsFullAdmin, users, type Db } from "@stubwise/db";
import { projectPermissionsOfUser, userIdsWithPermission } from "./project-access.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Chi rivede il lavoro di analisi di Claude su una task (sviluppo prodotti,
 * fetta 4b, P1; `docs/invariants/task-analysis.md`): la regola in UN posto.
 *
 * 1. La persona del tipo, se c'è e se «c'è ancora»: attiva, vera (mai Claude
 *    né una chiave API), con accesso al progetto e `tickets.edit` (deve poter
 *    confermare: review B1).
 * 2. Il ruolo del tipo: chi lo ha nel progetto e «c'è ancora», in ordine di
 *    NOME (il nome visibile, o l'email) e a parità di nome per ID; il primo.
 * 3. Altrimenti chi ha assegnato Claude (`requestedByUserId`: per
 *    un'automazione il suo proprietario), con gli stessi controlli.
 * 4. Altrimenti nessuno (null): la task resta senza assegnatario, mai di
 *    nuovo a Claude.
 */
export async function reviewerFor(
  db: Db | Tx,
  input: { projectId: string; taskTypeId: string | null; requestedByUserId: string | null },
): Promise<string | null> {
  const [type] = input.taskTypeId
    ? await db
        .select({ userId: projectTaskTypes.reviewerUserId, role: projectTaskTypes.reviewerRole })
        .from(projectTaskTypes)
        .where(and(eq(projectTaskTypes.id, input.taskTypeId), eq(projectTaskTypes.projectId, input.projectId)))
    : [];
  if (type?.userId && (await eligible(db, input.projectId, type.userId))) return type.userId;
  if (type?.role) {
    const holder = await firstHolderOfRole(db, input.projectId, type.role);
    if (holder) return holder;
  }
  if (input.requestedByUserId && (await eligible(db, input.projectId, input.requestedByUserId))) return input.requestedByUserId;
  return null;
}

/** Una persona vera, attiva, che vede il progetto. */
const personOk = and(isNull(users.deactivatedAt), eq(users.isAgent, false), eq(users.isApiKey, false));
const seesProject = (projectId: string) =>
  sql<boolean>`(exists (select 1 from ${projectAccess} where ${projectAccess.projectId} = ${projectId} and ${projectAccess.userId} = ${users.id} and ${projectAccessRowCounts}) or ${userIsFullAdmin(users.id)})`;

/**
 * Chi rivede deve poter CONFERMARE le bozze (review della 4b, B1): una persona
 * vera, attiva, con `tickets.edit` nel progetto (i full admin ce l'hanno).
 */
async function eligible(db: Db | Tx, projectId: string, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), personOk, seesProject(projectId)));
  if (!row) return false;
  return (await projectPermissionsOfUser(db, userId, projectId))?.has("tickets.edit") === true;
}

/** Il primo, per nome e poi per id, fra chi ha il ruolo (chiave del preset o id) nel progetto. */
async function firstHolderOfRole(db: Db | Tx, projectId: string, role: string): Promise<string | null> {
  const name = sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.email})`;
  const rows = await db
    .selectDistinct({ id: users.id, name })
    .from(projectAccess)
    .innerJoin(roles, eq(roles.id, projectAccess.roleId))
    .innerJoin(users, eq(users.id, projectAccess.userId))
    .where(
      and(
        eq(projectAccess.projectId, projectId),
        projectAccessRowCounts,
        sql`(${roles.presetKey} = ${role} or ${roles.id}::text = ${role})`,
        // B1: solo un ruolo di progetto che può confermare.
        eq(roles.scope, "project"),
        sql`${roles.permissions} @> array['tickets.edit']::text[]`,
        personOk,
      ),
    )
    .orderBy(asc(name), asc(users.id));
  // Il primo che può ancora confermare (un permesso tolto a lui personalmente lo salta).
  for (const r of rows) if (await eligible(db, projectId, r.id)) return r.id;
  return null;
}

/**
 * Le scelte di «chi rivede» per un progetto (verifica della review della 4b, C2):
 * la stessa regola di `checkReviewer` e di `reviewerFor`, in un posto. Le
 * persone vere e attive con `tickets.edit` nei permessi EFFETTIVI del progetto
 * (`userIdsWithPermission`: i full admin, chi lo ha dal ruolo, dai permessi
 * personali o dal reparto), per nome; i ruoli di PROGETTO che contengono
 * `tickets.edit`, preset e personalizzati, per nome.
 */
export async function reviewerChoices(
  db: Db | Tx,
  projectId: string,
): Promise<{ people: { id: string; name: string }[]; roles: { role: string; presetKey: string | null; name: string }[] }> {
  const ids = await userIdsWithPermission(db, "tickets.edit", projectId);
  const name = sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.email})`;
  const people = ids.length === 0 ? [] : await db.select({ id: users.id, name }).from(users).where(and(inArray(users.id, ids), personOk)).orderBy(asc(name), asc(users.id));
  const roleRows = await db
    .select({ id: roles.id, presetKey: roles.presetKey, name: roles.name })
    .from(roles)
    .where(and(eq(roles.scope, "project"), sql`${roles.permissions} @> array['tickets.edit']::text[]`))
    .orderBy(asc(roles.name), asc(roles.id));
  return { people, roles: roleRows.map((r) => ({ role: r.presetKey ?? r.id, presetKey: r.presetKey, name: r.name })) };
}
