import { customFieldGroups, customFields, departmentMembers, milestones, projectAccess, projectAccessRowCounts, projectClients, projects, projectStatuses, projectTaskTypes, roles, tickets, users, type Db } from "@stubwise/db";
import type { ApprovalWho, AutomationCustomFields, PlanPerson, PlanWorld } from "@stubwise/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { canDecideOn } from "./decision-requests.js";
import { projectPermissionsByProject, userIsFullAdmin } from "./project-access.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * IL MONDO DEI PIANI letto dal DB (area 7, fetta 1). Sta qui, e non nel
 * worker, perché lo usano anche le rotte del server (gli errori di
 * configurazione, chi approva, la prova): una regola sola. I piani delle azioni
 * (`plans.ts` di `@stubwise/shared`, gli stessi della prova e del prototipo)
 * leggono un `PlanWorld` SINCRONO; qui se ne carica un'istantanea prima di
 * ogni effetto, per i progetti e le persone che l'effetto nomina. Le regole
 * sono quelle del prototipo (`data/automations/visibility.ts`):
 *
 * - vede un progetto chi ne è membro, o un full admin;
 * - il RUOLO nel progetto è la chiave del preset (`project_lead`…) o, per un
 *   ruolo fatto a mano, il suo id; chi lo ha, in ordine alfabetico di nome,
 *   esclusi gli agenti (Claude);
 * - i destinatari di un reparto sono i suoi membri che vedono il progetto;
 * - i controlli delle scritture sono coi permessi del PROPRIETARIO nel
 *   progetto (`tickets.create`, `tickets.edit` per i traguardi,
 *   `backlog.create`): lanciano `forbidden` (→ `permission_lost`) o un dato
 *   non valido (→ `invalid_input`).
 *
 * Non c'è la disattivazione delle persone (area 9a, non integrata): nessuno è
 * disattivato. Un progetto «non c'è più» quando la riga non esiste.
 */
export interface WorldScope {
  ownerId: string;
  projectIds: readonly string[];
  /** Persone nominate dai passi (incaricati, destinatari, approvatori). */
  personIds?: readonly string[];
  /** Reparti nominati dai passi. */
  departmentIds?: readonly string[];
}

export async function loadPlanWorld(db: Db | Tx, scope: WorldScope): Promise<PlanWorld> {
  const projectIds = [...new Set(scope.projectIds.filter(Boolean))];
  const existing = new Set(
    projectIds.length === 0
      ? []
      : (await db.select({ id: projects.id }).from(projects).where(inArray(projects.id, projectIds))).map((p) => p.id),
  );

  // Sviluppo prodotti, fetta 4b: i tipi «analisi» vivi dei progetti e l'utente
  // di sistema Claude, per Claude incaricato da «crea task» e «aggiorna task».
  const analysisTypes = new Set(
    existing.size === 0
      ? []
      : (
          await db
            .select({ id: projectTaskTypes.id, projectId: projectTaskTypes.projectId })
            .from(projectTaskTypes)
            .where(and(inArray(projectTaskTypes.projectId, [...existing]), eq(projectTaskTypes.claudeWork, "analysis"), isNull(projectTaskTypes.archivedAt)))
        ).map((r) => `${r.projectId}:${r.id}`),
  );
  const [claudeRow] = await db.select({ id: users.id }).from(users).where(eq(users.isAgent, true)).limit(1);

  // I membri dei progetti, coi ruoli (chiave del preset o id del ruolo): da
  // `project_access` (0239), quindi anche le persone di una workspace, col ruolo
  // di workspace. Chi è membro per due vie ha DUE ruoli, e li ha entrambi.
  const memberRows =
    existing.size === 0
      ? []
      : await db
          .select({ projectId: projectAccess.projectId, userId: projectAccess.userId, presetKey: roles.presetKey, roleId: roles.id })
          .from(projectAccess)
          .innerJoin(roles, eq(roles.id, projectAccess.roleId))
          .where(and(inArray(projectAccess.projectId, [...existing]), projectAccessRowCounts));
  const membersOf = new Map<string, Map<string, Set<string>>>();
  for (const r of memberRows) {
    const m = membersOf.get(r.projectId) ?? new Map<string, Set<string>>();
    m.set(r.userId, (m.get(r.userId) ?? new Set<string>()).add(r.presetKey ?? r.roleId));
    membersOf.set(r.projectId, m);
  }

  // I reparti nominati: i loro membri, in ordine.
  const departmentIds = [...new Set(scope.departmentIds ?? [])];
  const deptRows =
    departmentIds.length === 0
      ? []
      : await db
          .select({ departmentId: departmentMembers.departmentId, userId: departmentMembers.userId })
          .from(departmentMembers)
          .where(inArray(departmentMembers.departmentId, departmentIds))
          .orderBy(asc(departmentMembers.position));

  // Le persone: membri, nominati, membri dei reparti, il proprietario.
  const personIds = [
    ...new Set([scope.ownerId, ...(scope.personIds ?? []), ...memberRows.map((r) => r.userId), ...deptRows.map((r) => r.userId)]),
  ].filter(Boolean);
  const peopleRows =
    personIds.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            name: sql<string>`coalesce(nullif(${users.displayName}, ''), ${users.email})`,
            isAgent: users.isAgent,
            fullAdmin: sql<boolean>`${userIsFullAdmin(users.id)}`,
            deactivated: sql<boolean>`${users.deactivatedAt} is not null`,
          })
          .from(users)
          .where(inArray(users.id, personIds));
  const homeRows =
    personIds.length === 0
      ? []
      : await db
          .select({ userId: departmentMembers.userId, departmentId: departmentMembers.departmentId })
          .from(departmentMembers)
          .where(inArray(departmentMembers.userId, personIds))
          .orderBy(asc(departmentMembers.position));
  const departmentsOf = new Map<string, string[]>();
  for (const r of homeRows) departmentsOf.set(r.userId, [...(departmentsOf.get(r.userId) ?? []), r.departmentId]);
  const people = new Map<string, PlanPerson & { fullAdmin: boolean; deactivated: boolean }>();
  for (const p of peopleRows) {
    people.set(p.id, { id: p.id, name: p.name, departmentIds: departmentsOf.get(p.id) ?? [], isClaude: p.isAgent, fullAdmin: p.fullAdmin === true, deactivated: p.deactivated === true });
  }

  const ownerPerms = await projectPermissionsByProject(db, scope.ownerId, [...existing]);
  const byName = (a: string, b: string) => (people.get(a)?.name ?? a).localeCompare(people.get(b)?.name ?? b);
  const canSee = (personId: string, projectId: string) =>
    existing.has(projectId) && (people.get(personId)?.fullAdmin === true || membersOf.get(projectId)?.has(personId) === true);
  const need = (owner: string, projectId: string, permission: string) => {
    if (owner !== scope.ownerId) throw new Error("forbidden");
    if (!existing.has(projectId)) throw new Error("not_found");
    if (!ownerPerms.get(projectId)?.has(permission as never)) throw new Error("forbidden");
  };
  const notBlank = (what: string, value: string) => {
    if (value.trim() === "") throw new Error(`${what} vuoto`);
  };

  return {
    person: (id) => people.get(id),
    // Review PR #225, I4: `users.deactivated_at`, come le rotte; una persona
    // disattivata non è incaricata, non decide e non ha un ruolo che conti.
    isDeactivated: (id) => people.get(id)?.deactivated === true,
    holdersOfRole: (projectId, role) =>
      [...(membersOf.get(projectId) ?? new Map<string, Set<string>>()).entries()]
        .filter(([id, keys]) => keys.has(role) && !people.get(id)?.isClaude && !people.get(id)?.deactivated)
        .map(([id]) => id)
        .sort(byName),
    departmentRecipients: (departmentId, projectId) =>
      [...new Set(deptRows.filter((r) => r.departmentId === departmentId).map((r) => r.userId))]
        .filter((id) => people.has(id) && !people.get(id)!.isClaude)
        .filter((id) => projectId === null || canSee(id, projectId))
        .sort(byName),
    canSeeProject: canSee,
    projectGone: (projectId) => !existing.has(projectId),
    checkNewTask: (owner, input) => {
      need(owner, input.projectId, "tickets.create");
      notBlank("titolo", input.title);
    },
    // Sviluppo prodotti, fetta 4.1 (review B1): valori e legami di una task, come dalle rotte.
    checkEditTasks: (owner, projectId) => need(owner, projectId, "tickets.edit"),
    // Sviluppo prodotti, fetta 4.2: le stesse richieste delle rotte.
    checkAskDecision: (owner, projectId) => need(owner, projectId, "tickets.comment"),
    checkRecordDecision: (owner, projectId) => need(owner, projectId, "decisions.record"),
    checkNewMilestone: (owner, projectId, input) => {
      need(owner, projectId, "tickets.edit");
      notBlank("nome", input.name);
    },
    checkNewRequest: (owner, input) => {
      need(owner, input.projectId, "backlog.create");
      notBlank("titolo", input.title);
    },
    defaultDepartmentOf: (personId) => people.get(personId)?.departmentIds[0] ?? null,
    // Fetta 4b: Claude incaricato (`claudeAssignment` in `@stubwise/shared`).
    taskTypeIsAnalysis: (projectId, taskTypeId) => analysisTypes.has(`${projectId}:${taskTypeId}`),
    claudeId: () => claudeRow?.id ?? null,
    checkStartRuns: (owner, projectId) => need(owner, projectId, "runs.start"),
  };
}

/** Un traguardo del progetto con quel nome esiste già (il nome è unico per progetto). */
export async function milestoneNameTaken(db: Db | Tx, projectId: string, name: string): Promise<boolean> {
  const [m] = await db.select({ id: milestones.id }).from(milestones).where(and(eq(milestones.projectId, projectId), eq(milestones.name, name)));
  return m !== undefined;
}

/**
 * Chi può approvare adesso, per `who` nel progetto del passo (R-J8, la regola
 * del prototipo `approversFor`): la persona indicata, chi ha il ruolo nel
 * progetto o il proprietario di ADESSO — e solo chi vede il progetto.
 * `projectId` null (non noto prima dell'evento): nessun controllo sul
 * progetto. La usano l'esecutore (worker) e le rotte (server).
 */
export async function approversFor(
  db: Db | Tx,
  automation: { ownerId: string | null },
  who: ApprovalWho,
  projectId: string | null,
): Promise<string[]> {
  const owner = automation.ownerId;
  const personIds = "personId" in who && who.personId ? [who.personId] : [];
  const world = await loadPlanWorld(db, { ownerId: owner ?? "", projectIds: projectId ? [projectId] : [], personIds: owner ? [owner, ...personIds] : personIds });
  let ids: string[];
  if ("owner" in who) ids = owner ? [owner] : [];
  else if ("personId" in who) ids = personIds;
  else ids = projectId ? world.holdersOfRole(projectId, who.projectRole) : [];
  return ids.filter((id) => !world.isDeactivated(id) && (projectId === null || world.canSeeProject(id, projectId)));
}

/**
 * I riferimenti di un «crea task» ricco (Sviluppo prodotti, fetta 4.1, D6), come li vede il
 * PROPRIETARIO, per il piano condiviso (`planTask`): tipo vivo, task del
 * progetto che vede (la regola di `tickets.view_all`: col permesso tutte,
 * senza solo quelle che ha chiesto), traguardo del progetto, azienda viva, i
 * campi vivi del tipo. Un'istantanea, come `loadPlanWorld`.
 */
export async function loadTaskRefs(
  db: Db | Tx,
  scope: { ownerId: string; projectId: string; taskTypeId: string | null; taskIds: readonly string[]; milestoneId: string | null; clientId: string | null },
): Promise<Required<Pick<PlanWorld, "taskTypeLive" | "taskVisible" | "milestoneInProject" | "companyLive" | "taskFieldType" | "taskInOtherProject">>> {
  // Review B8: un uuid vero (Postgres rifiuterebbe il resto con un errore, non con «non c'è»).
  const uuid = (v: string | null | undefined): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const { projectId } = scope;
  const [type] = uuid(scope.taskTypeId)
    ? await db.select({ id: projectTaskTypes.id }).from(projectTaskTypes).where(and(eq(projectTaskTypes.id, scope.taskTypeId), eq(projectTaskTypes.projectId, projectId), isNull(projectTaskTypes.archivedAt)))
    : [];
  const ids = scope.taskIds.filter(uuid);
  const perms = (await projectPermissionsByProject(db, scope.ownerId, [projectId])).get(projectId);
  const taskRows =
    ids.length === 0 ? [] : await db.select({ id: tickets.id, projectId: tickets.projectId, requestedBy: tickets.requestedByUserId }).from(tickets).where(inArray(tickets.id, ids));
  const own = taskRows.filter((r) => r.projectId === projectId);
  const elsewhere = new Set(taskRows.filter((r) => r.projectId !== projectId).map((r) => r.id));
  const visible = new Set(own.filter((r) => perms?.has("tickets.view_all") || r.requestedBy === scope.ownerId).map((r) => r.id));
  const [milestone] = uuid(scope.milestoneId)
    ? await db.select({ id: milestones.id }).from(milestones).where(and(eq(milestones.id, scope.milestoneId), eq(milestones.projectId, projectId)))
    : [];
  const [company] = uuid(scope.clientId)
    ? await db.select({ id: projectClients.id }).from(projectClients).where(and(eq(projectClients.id, scope.clientId), eq(projectClients.projectId, projectId), isNull(projectClients.archivedAt)))
    : [];
  const fieldRows = type
    ? await db
        .select({ key: customFields.key, type: customFields.type })
        .from(customFields)
        .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
        .where(
          and(
            eq(customFields.projectId, projectId),
            eq(customFieldGroups.appliesTo, "task_type"),
            eq(customFieldGroups.taskTypeId, type.id),
            isNull(customFields.archivedAt),
            isNull(customFieldGroups.archivedAt),
          ),
        )
    : [];
  const fieldTypes = new Map(fieldRows.map((f) => [f.key, f.type as string]));
  return {
    taskTypeLive: (p, id) => p === projectId && type?.id === id,
    taskVisible: (owner, p, id) => owner === scope.ownerId && p === projectId && visible.has(id),
    milestoneInProject: (p, id) => p === projectId && milestone?.id === id,
    companyLive: (p, id) => p === projectId && company?.id === id,
    taskFieldType: (p, t, key) => (p === projectId && t === type?.id ? (fieldTypes.get(key) ?? null) : null),
    taskInOtherProject: (p, id) => p === projectId && elsewhere.has(id),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * La task di un passo della fetta 4.2 dello sviluppo prodotti (trova, decisione, aggiornamento),
 * come la vede il PROPRIETARIO (la regola di `tickets.view_all`), chi fra
 * `personIds` la vede per decidere, e se lo stato indicato è del progetto. Un
 * id che non è un uuid vale come «non c'è». Un'istantanea, come `loadPlanWorld`.
 */
export async function loadTaskSubject(
  db: Db | Tx,
  scope: { ownerId: string; taskId: string; personIds?: readonly string[]; statusId?: string | null },
): Promise<Required<Pick<PlanWorld, "taskOf" | "canDecideOn" | "statusInProject">>> {
  const [task] = UUID.test(scope.taskId)
    ? await db
        .select({ projectId: tickets.projectId, requestedBy: tickets.requestedByUserId, taskTypeId: tickets.taskTypeId })
        .from(tickets)
        .where(eq(tickets.id, scope.taskId))
    : [];
  const perms = task ? (await projectPermissionsByProject(db, scope.ownerId, [task.projectId])).get(task.projectId) : undefined;
  const visible = !!task && (perms?.has("tickets.view_all") === true || task.requestedBy === scope.ownerId);
  const deciders = new Set<string>();
  if (task) for (const id of new Set(scope.personIds ?? [])) if (UUID.test(id) && (await canDecideOn(db, id, scope.taskId))) deciders.add(id);
  const [status] =
    task && scope.statusId && UUID.test(scope.statusId)
      ? await db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.id, scope.statusId), eq(projectStatuses.projectId, task.projectId)))
      : [];
  return {
    taskOf: (owner, id) => (owner === scope.ownerId && id === scope.taskId && visible ? { projectId: task!.projectId, taskTypeId: task!.taskTypeId } : null),
    canDecideOn: (personId, id) => id === scope.taskId && deciders.has(personId),
    statusInProject: (projectId, id) => !!status && status.id === id && task?.projectId === projectId,
  };
}

/**
 * I campi personalizzati del progetto come li vedono le automazioni (sviluppo prodotti,
 * fetta 4.1, D3): i campi vivi dei gruppi vivi, per bersaglio (i tipi di task e i
 * traguardi), con le colonne di una tabella. Servono a validare i dati
 * dell'inizio (`task.campi.*`, `traguardo.campi.*`) come il costruttore.
 */
export async function automationCustomFieldsOf(db: Db | Tx, projectId: string | null): Promise<AutomationCustomFields> {
  if (!projectId) return { task: [], milestone: [] };
  const rows = await db
    .select({ key: customFields.key, label: customFields.label, type: customFields.type, config: customFields.config, appliesTo: customFieldGroups.appliesTo })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFields.projectId, projectId), isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)))
    .orderBy(asc(customFieldGroups.position), asc(customFields.position));
  const out: AutomationCustomFields = { task: [], milestone: [] };
  for (const r of rows) {
    const columns = ((r.config as { columns?: { key: string; label: string; type: string; archived?: boolean }[] } | null)?.columns ?? [])
      .filter((c) => !c.archived)
      .map((c) => ({ key: c.key, label: c.label, type: c.type }));
    (r.appliesTo === "milestone" ? out.milestone : out.task).push({ key: r.key, label: r.label, type: r.type, ...(r.type === "table" ? { columns } : {}) });
  }
  return out;
}

/**
 * I tipi di task VIVI del progetto con le chiavi dei loro campi vivi (sviluppo prodotti,
 * fetta 4.1, review D4): la validazione segnala un tipo archiviato o un campo che il
 * tipo non ha più (`ValidateContext.taskTypeFields`).
 */
export async function liveTaskTypeFieldsOf(db: Db | Tx, projectId: string | null): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!projectId) return out;
  const types = await db
    .select({ id: projectTaskTypes.id })
    .from(projectTaskTypes)
    .where(and(eq(projectTaskTypes.projectId, projectId), isNull(projectTaskTypes.archivedAt)));
  for (const t of types) out.set(t.id, []);
  const rows = await db
    .select({ key: customFields.key, taskTypeId: customFieldGroups.taskTypeId })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFields.projectId, projectId), eq(customFieldGroups.appliesTo, "task_type"), isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)));
  for (const r of rows) if (r.taskTypeId && out.has(r.taskTypeId)) out.get(r.taskTypeId)!.push(r.key);
  return out;
}
