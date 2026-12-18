import { and, asc, count, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { InstancePermission } from "@stubwise/shared";
import { projects, projectTaskTypes, roles, tickets, users, type Db } from "@stubwise/db";
import type { CreateProjectTaskTypeInput, ProjectTaskType, TaskTypeReviewer, UpdateProjectTaskTypeInput } from "@stubwise/shared";
import { isUniqueViolation } from "../routes/shared.js";
import { projectPermissionsOfUser } from "@stubwise/notifications";
import { recordChange, type ChangeInput } from "./change-log.js";
import { projectObject } from "./project-settings-log.js";
import { visibleTasksCondition } from "./task-view.js";

/**
 * I tipi di task di un progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026; invariante
 * `docs/invariants/task-types.md`).
 * - Un tipo è un sottotipo dell'«attività»: vale solo su una task con
 *   `type = 'task'` (lo tiene il trigger `tickets_task_type`).
 * - Chi può: leggere l'elenco ogni membro; scrivere chi ha
 *   `project.settings.manage` (lo controlla la rotta). Un tipo di un altro
 *   progetto è 404.
 * - Si archiviano, non si eliminano, e non si riattivano (come i clienti,
 *   decisione di 46 del 14 dic 2026). Il nome è unico fra i VIVI del progetto,
 *   senza distinguere le maiuscole.
 * - Ogni scrittura lascia la sua voce nel registro delle modifiche, nella
 *   stessa transazione.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Viewer = { id: string; instancePermissions: ReadonlySet<InstancePermission> };
type Actor = Viewer & { email: string; isAgent?: boolean };
type TypeRow = typeof projectTaskTypes.$inferSelect;

export class ProjectTaskTypeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const notFound = () => new ProjectTaskTypeError(404, "not_found", "Not found");
const nameTaken = () => new ProjectTaskTypeError(409, "name_taken", "A task type with this name already exists in this project");
const archivedAlready = () => new ProjectTaskTypeError(400, "task_type_archived", "This task type is archived");
const invalidReviewer = () =>
  new ProjectTaskTypeError(400, "invalid_reviewer", "The reviewer must be an active person with access to the project, or a role of the project");

/**
 * Chi rivede dopo un'analisi (sviluppo prodotti, fetta 4b, P1), verificato alla
 * scrittura: una persona attiva, vera (mai Claude né una chiave API), con
 * accesso al progetto; o un ruolo che esiste (la chiave di un preset o l'id
 * di un ruolo, come le automazioni). Al lavoro la regola si rifà
 * (`reviewerFor`): chi nel frattempo è uscito vale come «manca».
 */
async function checkReviewer(db: Db | Tx, projectId: string, reviewer: TaskTypeReviewer): Promise<{ reviewerUserId: string | null; reviewerRole: string | null }> {
  if ("personId" in reviewer) {
    const [person] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, reviewer.personId), isNull(users.deactivatedAt), eq(users.isAgent, false), eq(users.isApiKey, false)));
    if (!person) throw invalidReviewer();
    // Review della 4b (B1): chi rivede deve poter CONFERMARE le bozze. I permessi effettivi
    // (ruolo ∪ personali ∪ reparto; full admin compresi) dicono anche se vede il progetto.
    if ((await projectPermissionsOfUser(db, person.id, projectId))?.has("tickets.edit") !== true) throw invalidReviewer();
    return { reviewerUserId: person.id, reviewerRole: null };
  }
  // B1: solo un ruolo di PROGETTO che contiene `tickets.edit`.
  const [role] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(
      and(
        sql`(${roles.presetKey} = ${reviewer.role} or ${roles.id}::text = ${reviewer.role})`,
        eq(roles.scope, "project"),
        sql`${roles.permissions} @> array['tickets.edit']::text[]`,
      ),
    )
    .limit(1);
  if (!role) throw invalidReviewer();
  return { reviewerUserId: null, reviewerRole: reviewer.role };
}

const reviewerOf = (r: Pick<TypeRow, "reviewerUserId" | "reviewerRole">): TaskTypeReviewer | null =>
  r.reviewerUserId ? { personId: r.reviewerUserId } : r.reviewerRole ? { role: r.reviewerRole } : null;
const reviewerText = (r: TaskTypeReviewer | null) => (r === null ? null : "personId" in r ? `person:${r.personId}` : `role:${r.role}`);

/** Le impostazioni di Claude della richiesta, pronte per la riga; gli assenti restano. */
async function claudeSettingsOf(
  db: Db | Tx,
  projectId: string,
  body: Pick<UpdateProjectTaskTypeInput, "claudeWork" | "claudeInstructions" | "reviewer">,
): Promise<Partial<Pick<TypeRow, "claudeWork" | "claudeInstructions" | "reviewerUserId" | "reviewerRole">>> {
  const out: Partial<Pick<TypeRow, "claudeWork" | "claudeInstructions" | "reviewerUserId" | "reviewerRole">> = {};
  if (body.claudeWork !== undefined) out.claudeWork = body.claudeWork;
  if (body.claudeInstructions !== undefined) out.claudeInstructions = body.claudeInstructions?.trim() ? body.claudeInstructions.trim() : null;
  if (body.reviewer !== undefined) Object.assign(out, body.reviewer === null ? { reviewerUserId: null, reviewerRole: null } : await checkReviewer(db, projectId, body.reviewer));
  return out;
}

/**
 * Una voce del registro per ogni impostazione di Claude cambiata (review della
 * 4b, B2): `params.setting` e i soli valori leggibili, mai prima/dopo grezzi.
 * La strada (`work`), chi rivede (`reviewerRole`, la chiave di un preset che il
 * client traduce, o `reviewerName`, il nome di allora di una persona o di un
 * ruolo personalizzato: mai un id), e per le istruzioni NIENTE testo: la frase
 * dice solo che sono cambiate.
 */
async function claudeSettingChanges(db: Db | Tx, before: TypeRow, after: TypeRow): Promise<Record<string, string>[]> {
  const out: Record<string, string>[] = [];
  if (before.claudeWork !== after.claudeWork) out.push({ setting: "claudeWork", work: after.claudeWork });
  if (before.claudeInstructions !== after.claudeInstructions) out.push({ setting: "claudeInstructions" });
  if (reviewerText(reviewerOf(before)) !== reviewerText(reviewerOf(after))) {
    if (after.reviewerRole) {
      // Verifica della review, B2: un ruolo personalizzato si scrive col suo nome, non con l'id.
      const [role] = await db
        .select({ presetKey: roles.presetKey, name: roles.name })
        .from(roles)
        .where(sql`(${roles.presetKey} = ${after.reviewerRole} or ${roles.id}::text = ${after.reviewerRole})`)
        .limit(1);
      if (role?.presetKey) out.push({ setting: "reviewer", reviewerRole: role.presetKey });
      else out.push({ setting: "reviewer", reviewerName: role?.name ?? "" });
    } else if (after.reviewerUserId) {
      const [p] = await db.select({ name: sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.email})` }).from(users).where(eq(users.id, after.reviewerUserId));
      out.push({ setting: "reviewer", reviewerName: p?.name ?? "" });
    } else out.push({ setting: "reviewer" });
  }
  return out;
}

const typeObject = (t: Pick<TypeRow, "id" | "name">) => ({ type: "project_task_type", id: t.id, label: t.name });
const actorOf = (actor: Actor): ChangeInput["actor"] => ({ id: actor.id, email: actor.email, ...(actor.isAgent ? { isAgent: true } : {}) });

/** Il tipo del progetto (vivo o archiviato), o 404 — anche quando è di un altro progetto. */
async function typeOfProject(db: Db | Tx, projectId: string, taskTypeId: string): Promise<TypeRow> {
  const [row] = await db.select().from(projectTaskTypes).where(and(eq(projectTaskTypes.id, taskTypeId), eq(projectTaskTypes.projectId, projectId)));
  if (!row) throw notFound();
  return row;
}

async function nameInUse(db: Db | Tx, projectId: string, name: string, exceptId?: string): Promise<boolean> {
  const [hit] = await db
    .select({ id: projectTaskTypes.id })
    .from(projectTaskTypes)
    .where(
      and(
        eq(projectTaskTypes.projectId, projectId),
        isNull(projectTaskTypes.archivedAt),
        sql`lower(${projectTaskTypes.name}) = lower(${name})`,
        exceptId ? sql`${projectTaskTypes.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(hit);
}

/**
 * Le viste, col numero di task che portano ogni tipo (UNA query per i
 * conteggi). Si contano solo le task che chi guarda VEDE (review della #215):
 * senza `tickets.view_all` un conteggio di tutte direbbe quante task altrui
 * esistono (la regola degli elenchi, `docs/invariants/permissions.md`).
 */
async function views(db: Db, rows: TypeRow[], viewer: Viewer): Promise<ProjectTaskType[]> {
  const visible = rows.length > 0 ? await visibleTasksCondition(db, viewer) : undefined;
  const counts =
    rows.length > 0
      ? await db
          .select({ id: tickets.taskTypeId, n: count() })
          .from(tickets)
          .where(and(inArray(tickets.taskTypeId, rows.map((r) => r.id)), ...(visible ? [visible] : [])))
          .groupBy(tickets.taskTypeId)
      : [];
  const countOf = new Map(counts.map((c) => [c.id, c.n]));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    position: r.position,
    archivedAt: r.archivedAt?.toISOString() ?? null,
    taskCount: countOf.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    claudeWork: r.claudeWork,
    claudeInstructions: r.claudeInstructions,
    reviewer: reviewerOf(r),
  }));
}

export async function listProjectTaskTypes(db: Db, viewer: Viewer, projectId: string, opts: { includeArchived: boolean }): Promise<{ items: ProjectTaskType[] }> {
  const rows = await db
    .select()
    .from(projectTaskTypes)
    .where(and(eq(projectTaskTypes.projectId, projectId), opts.includeArchived ? undefined : isNull(projectTaskTypes.archivedAt)))
    .orderBy(asc(projectTaskTypes.position), asc(projectTaskTypes.createdAt), asc(projectTaskTypes.id));
  return { items: await views(db, rows, viewer) };
}

export async function createProjectTaskType(db: Db, actor: Actor, projectId: string, body: CreateProjectTaskTypeInput): Promise<ProjectTaskType> {
  const name = body.name.trim();
  const row = await db.transaction(async (tx) => {
    if (await nameInUse(tx, projectId, name)) throw nameTaken();
    const claude = await claudeSettingsOf(tx, projectId, body);
    // In fondo, dopo tutti (anche gli archiviati: tornerebbero in mezzo se un giorno si riattivassero).
    const [{ last }] = (await tx.select({ last: max(projectTaskTypes.position) }).from(projectTaskTypes).where(eq(projectTaskTypes.projectId, projectId))) as [
      { last: number | null },
    ];
    let created: TypeRow;
    try {
      [created] = (await tx
        .insert(projectTaskTypes)
        .values({ projectId, name, position: (last ?? 0) + 1, createdByUserId: actor.id, ...claude })
        .returning()) as [TypeRow];
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
    await recordChange(tx, { type: "project.task_type_created", actor: actorOf(actor), projectId, data: { object: typeObject(created) } });
    return created;
  });
  return (await views(db, [row], actor))[0]!;
}

/**
 * Rinomina e, dalla fetta 4b, le impostazioni di Claude (strada, istruzioni,
 * chi rivede). Un tipo archiviato non si tocca. Lo stesso valore non è un
 * cambio; ogni cambio lascia la sua voce nel registro.
 */
export async function updateProjectTaskType(
  db: Db,
  actor: Actor,
  projectId: string,
  taskTypeId: string,
  body: UpdateProjectTaskTypeInput,
): Promise<ProjectTaskType> {
  const current = await typeOfProject(db, projectId, taskTypeId);
  if (current.archivedAt) throw archivedAlready();
  const trimmed = body.name?.trim();
  const name = trimmed === undefined || trimmed === current.name ? undefined : trimmed;
  const row = await db.transaction(async (tx) => {
    if (name !== undefined && (await nameInUse(tx, projectId, name, taskTypeId))) throw nameTaken();
    const claude = await claudeSettingsOf(tx, projectId, body);
    if (name === undefined && Object.keys(claude).length === 0) return current;
    let updated: TypeRow | undefined;
    try {
      [updated] = await tx
        .update(projectTaskTypes)
        .set({ ...(name !== undefined ? { name } : {}), ...claude, updatedAt: new Date() })
        .where(and(eq(projectTaskTypes.id, taskTypeId), isNull(projectTaskTypes.archivedAt)))
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }
    if (!updated) throw archivedAlready();
    if (name !== undefined) {
      await recordChange(tx, {
        type: "project.task_type_updated",
        actor: actorOf(actor),
        projectId,
        data: { object: typeObject(updated), before: current.name, after: updated.name },
      });
    }
    for (const params of await claudeSettingChanges(tx, current, updated)) {
      await recordChange(tx, { type: "project.task_type_updated", actor: actorOf(actor), projectId, data: { object: typeObject(updated), params } });
    }
    return updated;
  });
  return (await views(db, [row], actor))[0]!;
}

/** Archivia: sparisce dalle scelte; le task che lo avevano lo tengono. Niente «riattiva» in v1. */
export async function archiveProjectTaskType(db: Db, actor: Actor, projectId: string, taskTypeId: string): Promise<ProjectTaskType> {
  await typeOfProject(db, projectId, taskTypeId);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(projectTaskTypes)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(projectTaskTypes.id, taskTypeId), isNull(projectTaskTypes.archivedAt)))
      .returning();
    if (!updated) throw archivedAlready();
    await recordChange(tx, { type: "project.task_type_archived", actor: actorOf(actor), projectId, data: { object: typeObject(updated) } });
    return updated;
  });
  return (await views(db, [row], actor))[0]!;
}

/**
 * Il nuovo ordine dei tipi VIVI: `ids` deve essere esattamente quell'insieme
 * (400 `invalid_order` altrimenti: un elenco scritto su una pagina vecchia,
 * con un tipo aggiunto o archiviato nel frattempo, non si applica a metà). Le
 * righe vive si bloccano prima del confronto, così due riordini non si
 * mescolano. Gli archiviati restano dove sono.
 */
export async function reorderProjectTaskTypes(db: Db, actor: Actor, projectId: string, ids: string[]): Promise<{ items: ProjectTaskType[] }> {
  await db.transaction(async (tx) => {
    const live = await tx
      .select({ id: projectTaskTypes.id, position: projectTaskTypes.position })
      .from(projectTaskTypes)
      .where(and(eq(projectTaskTypes.projectId, projectId), isNull(projectTaskTypes.archivedAt)))
      .orderBy(asc(projectTaskTypes.position), asc(projectTaskTypes.createdAt), asc(projectTaskTypes.id))
      .for("update");
    const same = new Set(ids).size === ids.length && ids.length === live.length && live.every((l) => ids.includes(l.id));
    if (!same) throw new ProjectTaskTypeError(400, "invalid_order", "The order must list every active task type of the project, once");
    if (live.every((l, i) => l.id === ids[i])) return;
    // I vivi prendono 1..n nel nuovo ordine; gli archiviati tengono il loro numero (non si scelgono più).
    for (const [i, id] of ids.entries()) {
      await tx.update(projectTaskTypes).set({ position: i + 1, updatedAt: new Date() }).where(eq(projectTaskTypes.id, id));
    }
    const [project] = await tx.select({ id: projects.id, code: projects.code }).from(projects).where(eq(projects.id, projectId));
    await recordChange(tx, { type: "project.task_types_reordered", actor: actorOf(actor), projectId, data: { object: projectObject(project!) } });
  });
  return listProjectTaskTypes(db, actor, projectId, { includeArchived: false });
}
