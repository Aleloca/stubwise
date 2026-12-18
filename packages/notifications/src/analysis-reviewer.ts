import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { projectAccess, projectAccessRowCounts, projectTaskTypes, roles, userIsFullAdmin, users, type Db } from "@stubwise/db";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Chi rivede il lavoro di analisi di Claude su una task (sviluppo prodotti,
 * fetta 4b, P1; `docs/invariants/task-analysis.md`): la regola in UN posto.
 *
 * 1. La persona del tipo, se c'è e se «c'è ancora»: attiva, vera (mai Claude
 *    né una chiave API), con accesso al progetto (una riga che conta, o full
 *    admin).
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

async function eligible(db: Db | Tx, projectId: string, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), personOk, seesProject(projectId)));
  return Boolean(row);
}

/** Il primo, per nome e poi per id, fra chi ha il ruolo (chiave del preset o id) nel progetto. */
async function firstHolderOfRole(db: Db | Tx, projectId: string, role: string): Promise<string | null> {
  const name = sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.email})`;
  const [row] = await db
    .selectDistinct({ id: users.id, name })
    .from(projectAccess)
    .innerJoin(roles, eq(roles.id, projectAccess.roleId))
    .innerJoin(users, eq(users.id, projectAccess.userId))
    .where(and(eq(projectAccess.projectId, projectId), projectAccessRowCounts, sql`(${roles.presetKey} = ${role} or ${roles.id}::text = ${role})`, personOk))
    .orderBy(asc(name), asc(users.id))
    .limit(1);
  return row?.id ?? null;
}
