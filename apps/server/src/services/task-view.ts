import {
  agentQuestions,
  aiJobs,
  attachments,
  backlogItemTickets,
  comments,
  decisionRequests,
  projectClients,
  projectTaskTypes,
  projectStatuses,
  projects,
  ticketEvents,
  ticketFollowers,
  ticketLinks,
  tickets,
  type Db,
  projectCodeAliases,
} from "@stubwise/db";
import { customFieldValuesFor } from "./custom-field-values.js";
import {
  WEEK_TIME_ZONE,
  canMove,
  mondayToIsoWeek,
  periodRange,
  sizeFromEffort,
  stallOf,
  uiTypeOf,
  type AiJobStatus,
  type ClaudeWorkStateView,
  type ClientRef,
  type TaskTypeRef,
  type InstancePermission,
  type Stall,
  type StatusFamily,
  type TaskListQuery,
  type TaskViewData,
  type TicketSource,
  type TicketType,
} from "@stubwise/shared";
import { supportCodesForTickets } from "./support-links.js";
import { productOriginsForItems } from "./product-origins.js";
import { latestAppliedClosures } from "./closures.js";
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import {
  inProjects,
  isAllProjects,
  projectIdsWithPermission,
  projectPermissionsMap,
  visibleProjectIds,
} from "../auth/access.js";

/**
 * Le viste delle task nella forma del prototipo (integrazione area 2, fetta
 * 1). Le regole derivate (ferme, stato di Claude, tipi, taglie) le calcola il
 * server qui: il client le legge, non le deduce (`docs/invariants/permissions.md`
 * e la famiglia «si derivano a lettura» in `CLAUDE.md`).
 *
 * Il caricamento è a BATCH: una query per relazione, non una per task.
 */

export interface TaskViewer {
  id: string;
  instancePermissions: ReadonlySet<InstancePermission>;
}

/** Il tetto dell'elenco: il prototipo non pagina. */
export const TASK_LIST_CAP = 2000;

/**
 * La visibilità di `GET /api/tickets`, nella WHERE: i progetti che chi guarda
 * vede, e dentro quelli senza `tickets.view_all` solo le task chieste da sé.
 */
export async function visibleTasksCondition(db: Db, viewer: TaskViewer): Promise<SQL | undefined> {
  const conditions: SQL[] = [];
  const visible = inProjects(tickets.projectId, await visibleProjectIds(db, viewer));
  if (visible) conditions.push(visible);
  const viewAll = await projectIdsWithPermission(db, viewer, "tickets.view_all");
  // Un full admin: ovunque (gli archiviati li toglie già la visibilità sopra).
  if (!isAllProjects(viewAll)) {
    const own = eq(tickets.requestedByUserId, viewer.id);
    conditions.push(viewAll.length > 0 ? or(inArray(tickets.projectId, [...viewAll]), own)! : own);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

/**
 * Oggi del server, come data nel fuso della settimana (`WEEK_TIME_ZONE`,
 * Europe/Rome): lo stesso giorno di `stubwise_current_monday()` nel DB, così
 * «questa settimana», lo slittamento e le ferme non si contraddicono a
 * cavallo della mezzanotte.
 */
export function serverToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: WEEK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * L'intervallo del periodo di una query: assoluto se ci sono gli estremi,
 * altrimenti il preset con `periodRange` di `@stubwise/shared` (lo stesso del
 * finto e dell'app: una regola, un posto).
 */
function queryPeriodRange(q: TaskListQuery, today: string): { from: string; to: string } | null {
  if (q.periodFrom && q.periodTo) return { from: q.periodFrom, to: q.periodTo };
  return q.periodPreset ? periodRange({ kind: "relative", preset: q.periodPreset }, today) : null;
}

const DB_TYPES_FOR_UI: Record<string, TicketType[]> = {
  bug: ["bug"],
  feature: ["feature", "feedback"],
  activity: ["task", "review"],
};

/**
 * La settimana EFFETTIVA (`stubwise_effective_week`: la pianificata, o la
 * corrente se è passata e la task è aperta, o quella di chiusura) in forma
 * SARGABLE (fix della review della fetta 2). Per le task aperte la settimana
 * effettiva è `greatest(planned_week, lunedì corrente)`, quindi la condizione
 * si scrive su `planned_week` nuda — e l'indice
 * `tickets_assignee_planned_week_idx` (sulle aperte) serve; solo le chiuse
 * passano dalla funzione. Il risultato è identico alla funzione
 * (`week-conditions.test.ts`).
 */
export function effectiveWeekIs(monday: string): SQL {
  // In testa una condizione sempre vera (la settimana effettiva non è mai
  // prima della pianificata): porta `planned_week` nella condizione dell'indice.
  return sql`(${tickets.plannedWeek} <= ${monday}::date and (
    (${tickets.closedAt} is null and (
      (${tickets.plannedWeek} = ${monday}::date and ${tickets.plannedWeek} >= stubwise_current_monday())
      or (${tickets.plannedWeek} < stubwise_current_monday() and stubwise_current_monday() = ${monday}::date)
    ))
    or (${tickets.closedAt} is not null
      and stubwise_effective_week(${tickets.plannedWeek}, ${tickets.closedAt}) = ${monday}::date)
  ))`;
}

/** La settimana effettiva (lunedì–domenica) si sovrappone a `[from, to]` (date ISO, estremi inclusi). */
export function effectiveWeekOverlaps(from: string, to: string): SQL {
  return sql`(${tickets.plannedWeek} <= ${to}::date and (
    (${tickets.closedAt} is null and (
      (${tickets.plannedWeek} >= stubwise_current_monday()
        and ${tickets.plannedWeek} between (${from}::date - 6) and ${to}::date)
      or (${tickets.plannedWeek} < stubwise_current_monday()
        and stubwise_current_monday() <= ${to}::date and stubwise_current_monday() + 6 >= ${from}::date)
    ))
    or (${tickets.closedAt} is not null
      and stubwise_effective_week(${tickets.plannedWeek}, ${tickets.closedAt}) <= ${to}::date
      and stubwise_effective_week(${tickets.plannedWeek}, ${tickets.closedAt}) + 6 >= ${from}::date)
  ))`;
}

/**
 * I filtri di `FilterCriteria` che si esprimono in SQL (tutti tranne
 * `stalled`). `viewerId` risolve `assigneeIds=me` (area 10, F8): sul server,
 * mai nel client.
 */
export function taskFilterConditions(q: TaskListQuery, today: string, viewerId: string): SQL[] {
  const c: SQL[] = [];
  if (q.projectIds?.length) c.push(inArray(tickets.projectId, q.projectIds));
  if (q.departmentIds?.length) c.push(inArray(tickets.departmentId, q.departmentIds));
  if (q.assigneeIds?.length) {
    const ids = q.assigneeIds.flatMap((a) => (a === "none" ? [] : a === "me" ? [viewerId] : [a]));
    const parts: SQL[] = [];
    if (ids.length) parts.push(inArray(tickets.assigneeId, ids));
    if (q.assigneeIds.includes("none")) parts.push(isNull(tickets.assigneeId));
    c.push(or(...parts)!);
  }
  if (q.families?.length) c.push(inArray(projectStatuses.family, q.families));
  if (q.statusIds?.length) c.push(inArray(tickets.statusId, q.statusIds));
  if (q.sizes?.length) {
    const efforts = q.sizes.flatMap((s) => (s === "none" ? [] : [["XS", "S", "M", "L", "XL"].indexOf(s) + 1]));
    const parts: SQL[] = [];
    if (efforts.length) parts.push(inArray(tickets.effort, efforts));
    if (q.sizes.includes("none")) parts.push(isNull(tickets.effort));
    c.push(or(...parts)!);
  }
  if (q.milestoneIds?.length) c.push(inArray(tickets.milestoneId, q.milestoneIds));
  // Il cliente di progetto (4 dic 2026); `none` = senza cliente, come per l'assegnatario.
  if (q.clientIds?.length) {
    const ids = q.clientIds.filter((id) => id !== "none");
    const parts: SQL[] = [];
    if (ids.length) parts.push(inArray(tickets.clientId, ids));
    if (q.clientIds.includes("none")) parts.push(isNull(tickets.clientId));
    c.push(or(...parts)!);
  }
  // Il ruolo dell'azienda (Sviluppo prodotti, fetta 3, D6): le task la cui azienda ha ALMENO uno dei ruoli
  // (in AND con `clientIds`). Un'azienda archiviata conta: il ruolo è suo, non della scelta.
  if (q.clientRoles?.length) {
    const roles = sql.join(q.clientRoles.map((r) => sql`${r}`), sql`, `);
    c.push(sql`${tickets.clientId} in (select ${projectClients.id} from ${projectClients} where ${projectClients.roles} && array[${roles}]::text[])`);
  }
  // Il tipo base e il tipo di task del progetto (Sviluppo prodotti, fetta 1a): lo stesso chip
  // «Type», in OR (decisione di 46, review della #215). `none` = un'ATTIVITÀ
  // senza tipo di progetto (`type = 'task'` e nessun tipo), non anche bug e
  // feature. La stessa regola di `matches` del finto (`domain/filters.ts`).
  if (q.types?.length || q.taskTypeIds?.length) {
    const parts: SQL[] = [];
    if (q.types?.length) parts.push(inArray(tickets.type, q.types.flatMap((t) => DB_TYPES_FOR_UI[t] ?? [])));
    const ids = (q.taskTypeIds ?? []).filter((id) => id !== "none");
    if (ids.length) parts.push(inArray(tickets.taskTypeId, ids));
    if (q.taskTypeIds?.includes("none")) parts.push(and(eq(tickets.type, "task"), isNull(tickets.taskTypeId))!);
    c.push(or(...parts)!);
  }
  if (q.priorities?.length) c.push(inArray(tickets.priority, q.priorities));
  const text = q.text?.trim().toLowerCase();
  if (text) {
    const like = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    c.push(
      // Anche col codice vecchio del progetto («brv2-12» dopo BRV2 → NEW, alias del 10 dic 2026).
      sql`(lower(${tickets.title}) like ${like} or lower(${projects.code} || '-' || ${tickets.number}) like ${like} or exists (select 1 from ${projectCodeAliases} where ${projectCodeAliases.projectId} = ${tickets.projectId} and lower(${projectCodeAliases.code} || '-' || ${tickets.number}) like ${like}))`,
    );
  }
  if (q.periodField) {
    const range = queryPeriodRange(q, today);
    if (range) {
      if (q.periodField === "created") {
        c.push(gte(sql`(${tickets.createdAt} at time zone 'UTC')::date`, sql`${range.from}::date`));
        c.push(lte(sql`(${tickets.createdAt} at time zone 'UTC')::date`, sql`${range.to}::date`));
      } else if (q.periodField === "closed") {
        c.push(gte(sql`(${tickets.closedAt} at time zone 'UTC')::date`, sql`${range.from}::date`));
        c.push(lte(sql`(${tickets.closedAt} at time zone 'UTC')::date`, sql`${range.to}::date`));
      } else if (q.periodField === "due") {
        c.push(gte(tickets.dueDate, range.from));
        c.push(lte(tickets.dueDate, range.to));
      } else {
        // La settimana (effettiva, cioè con lo slittamento) si sovrappone al periodo.
        c.push(effectiveWeekOverlaps(range.from, range.to));
      }
    }
  }
  return c;
}

const SOURCE: Record<TicketSource, NonNullable<TaskViewData["source"]>> = {
  manual: "manual",
  sdk_error: "sdk",
  sdk_feedback: "sdk",
  api: "api",
  slack: "slack",
  webhook: "webhook",
  widget: "widget",
  email: "email",
  automation: "automation",
  // Area 8, F4b (0182): una task nata dall'analisi di un server.
  server: "server",
};

/** Lo stato del lavoro di Claude dall'ultimo job della task. */
export function claudeStateOf(status: AiJobStatus | null): ClaudeWorkStateView {
  switch (status) {
    case null:
      return "none";
    case "queued":
    case "triaging":
    case "fixing":
      return "working";
    case "awaiting_input":
      return "awaiting_answer";
    case "awaiting_plan_approval":
      return "awaiting_approval";
    case "held":
    case "failed":
    case "pr_closed":
      return "stopped";
    case "pr_opened":
    case "pr_merged":
    // Sviluppo prodotti, fetta 4b: un'analisi finita (bozze scritte).
    case "completed":
      return "done";
    case "skipped":
      return "none";
  }
}

const LINK_KIND = { blocks: "blocks", relates_to: "relates", parent: "parent" } as const;

export interface LoadedTask {
  view: TaskViewData;
  family: StatusFamily;
}

/**
 * Le viste delle task che chi guarda vede e che rispettano `where`, al più
 * `limit`. La visibilità sta QUI, non nel chiamante: nessuna lettura delle
 * task la dimentica.
 */
/**
 * La lettura principale delle task che chi guarda vede (la riga, la famiglia,
 * l'ultima attività, la settimana effettiva e gli slittamenti), con la
 * visibilità QUI. La usano `loadTaskViews` (che ci aggiunge il resto della
 * vista) e `loadStallTasks` (lotto 7, revisione I-1: solo ciò che serve a
 * `stallsOf`), così le espressioni non esistono in due copie.
 */
/**
 * Le espressioni DERIVATE di una task che leggono sia la vista sia la regola
 * delle ferme (revisione 8–9, M-12): in UN posto, così la lettura ridotta non
 * ne ha una copia. Lo slittamento (fetta 2): la regola sta nel DB.
 */
function derivedTaskColumns() {
  return {
    lastActivityAt: sql<Date>`greatest(
    ${tickets.updatedAt},
    coalesce((select max(c.created_at) from ${comments} c where c.ticket_id = ${tickets.id}), ${tickets.updatedAt}),
    coalesce((select max(e.created_at) from ${ticketEvents} e where e.ticket_id = ${tickets.id}), ${tickets.updatedAt})
  )`,
    effectiveWeek: sql<string | null>`to_char(stubwise_effective_week(${tickets.plannedWeek}, ${tickets.closedAt}), 'YYYY-MM-DD')`,
    slips: sql<number>`(${tickets.slipCount} + stubwise_slip_weeks(${tickets.plannedWeek}, ${tickets.closedAt}))::int`,
  };
}

/** M-12: gli id a lotti, sotto il tetto dei parametri di Postgres (65.535 per query). */
export const ID_BATCH = 5_000;
export function batches<T>(items: readonly T[], size = ID_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function loadTaskRows(db: Db, viewer: TaskViewer, where: SQL[], limit?: number) {
  const visible = await visibleTasksCondition(db, viewer);
  const rows = await db
    .select({
      t: tickets,
      code: projects.code,
      family: projectStatuses.family,
      ...derivedTaskColumns(),
    })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
    .where(and(...(visible ? [visible] : []), ...where))
    .orderBy(asc(projects.code), asc(tickets.number))
    .limit(limit ?? Number.MAX_SAFE_INTEGER);
  return { rows, visible };
}

/** La forma di una task che `stallsOf` legge: i soli campi della regola. */
export interface StallTask {
  view: Pick<TaskViewData, "id" | "projectId" | "assigneeId" | "manualStall" | "links" | "lastActivityAt" | "plannedWeek" | "slipCount">;
  family: StatusFamily;
}

/** Il collegamento di una task verso una che chi guarda vede (l'id di un'invisibile non esce). A lotti (M-12). */
async function visibleLinksOf(db: Db, ids: string[], visible: SQL | undefined) {
  const out = [];
  for (const chunk of batches(ids)) {
    out.push(
      ...(await db
        .select({
          sourceTicketId: ticketLinks.sourceTicketId,
          targetTicketId: ticketLinks.targetTicketId,
          kind: ticketLinks.kind,
          createdAt: ticketLinks.createdAt,
        })
        .from(ticketLinks)
        .innerJoin(tickets, eq(tickets.id, ticketLinks.targetTicketId))
        .where(and(inArray(ticketLinks.sourceTicketId, chunk), ...(visible ? [visible] : [])))
        .orderBy(asc(ticketLinks.createdAt))),
    );
  }
  return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * Il blocco vero di una pagina di task (Sviluppo prodotti, fetta 2, D8), in UNA query per lotto:
 * il primo bloccante aperto (`stubwise_open_blocker_of`, diretto o di un
 * antenato) e l'antenato da cui eredita. Un id che chi guarda non vede esce
 * null: il blocco resta, il riferimento no.
 */
export async function blockedByOf(db: Db, ids: readonly string[], visible: SQL | undefined): Promise<Map<string, { taskId: string | null; viaParentId: string | null }>> {
  const found: { id: string; blocker: string; via: string | null }[] = [];
  for (const chunk of batches([...ids])) {
    const list = sql.join(chunk.map((id) => sql`${id}::uuid`), sql`, `);
    const rows = await db.execute<{ id: string; blocker_id: string; via_id: string | null }>(
      sql`select t.id, o.blocker_id, o.via_id from unnest(array[${list}]) as t(id) cross join lateral stubwise_open_blocker_of(t.id) o`,
    );
    for (const r of rows) found.push({ id: r.id, blocker: r.blocker_id, via: r.via_id });
  }
  const out = new Map<string, { taskId: string | null; viaParentId: string | null }>();
  if (found.length === 0) return out;
  const refs = [...new Set(found.flatMap((f) => (f.via ? [f.blocker, f.via] : [f.blocker])))];
  const seen = new Set<string>();
  for (const chunk of batches(refs)) {
    const rows = await db.select({ id: tickets.id }).from(tickets).where(and(inArray(tickets.id, chunk), ...(visible ? [visible] : [])));
    for (const r of rows) seen.add(r.id);
  }
  for (const f of found) out.set(f.id, { taskId: seen.has(f.blocker) ? f.blocker : null, viaParentId: f.via && seen.has(f.via) ? f.via : null });
  return out;
}

const manualStallOf = (t: Pick<typeof tickets.$inferSelect, "manualStallReason" | "manualStallSince" | "manualStallNote" | "manualStallByUserId">) =>
  t.manualStallReason && t.manualStallSince
    ? { reason: t.manualStallReason, note: t.manualStallNote ?? "", since: t.manualStallSince.toISOString(), byId: t.manualStallByUserId }
    : null;

/**
 * Lotto 7, revisione I-1: le task che rispettano `where` nella forma ridotta
 * che basta a `stallsOf`, SENZA tetto e senza costruire le viste intere
 * (follower, allegati, lavori, origini, permessi). Per contare le ferme.
 */
export async function loadStallTasks(db: Db, viewer: TaskViewer, where: SQL[]): Promise<StallTask[]> {
  // M-12: solo le colonne della regola, non la riga intera (senza tetto: per contare).
  const visible = await visibleTasksCondition(db, viewer);
  const rows = (
    await db
      .select({
        id: tickets.id,
        projectId: tickets.projectId,
        assigneeId: tickets.assigneeId,
        manualStallReason: tickets.manualStallReason,
        manualStallSince: tickets.manualStallSince,
        manualStallNote: tickets.manualStallNote,
        manualStallByUserId: tickets.manualStallByUserId,
        family: projectStatuses.family,
        ...derivedTaskColumns(),
      })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
      .where(and(...(visible ? [visible] : []), ...where))
  ).map(({ family, lastActivityAt, effectiveWeek, slips, ...t }) => ({ t, family, lastActivityAt, effectiveWeek, slips }));
  if (rows.length === 0) return [];
  const links = await visibleLinksOf(db, rows.map((r) => r.t.id), visible);
  const linksOf = new Map<string, typeof links>();
  for (const l of links) linksOf.set(l.sourceTicketId, [...(linksOf.get(l.sourceTicketId) ?? []), l]);
  return rows.map(({ t, family, lastActivityAt, effectiveWeek, slips }) => ({
    family,
    view: {
      id: t.id,
      projectId: t.projectId,
      assigneeId: t.assigneeId,
      manualStall: manualStallOf(t),
      links: (linksOf.get(t.id) ?? []).map((l) => ({ kind: LINK_KIND[l.kind], taskId: l.targetTicketId })),
      lastActivityAt: new Date(lastActivityAt).toISOString(),
      plannedWeek: effectiveWeek ? mondayToIsoWeek(effectiveWeek) : null,
      slipCount: slips,
    },
  }));
}

/** I clienti di progetto citati da una pagina di task o richieste, in UNA query (`clientRefSchema`). */
export async function clientRefsOf(db: Db, ids: readonly (string | null)[]): Promise<Map<string, ClientRef>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: projectClients.id, name: projectClients.name, archivedAt: projectClients.archivedAt, roles: projectClients.roles })
    .from(projectClients)
    .where(inArray(projectClients.id, unique));
  // I ruoli (Sviluppo prodotti, fetta 3, D5): il riferimento dice anche se è un cliente, un fornitore o un partner.
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, archived: r.archivedAt !== null, roles: r.roles }]));
}

/** I tipi di task delle task (Sviluppo prodotti, fetta 1a), con il segno «archiviato»: UNA query per pagina. */
export async function taskTypeRefsOf(db: Db, ids: readonly (string | null)[]): Promise<Map<string, TaskTypeRef>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: projectTaskTypes.id, name: projectTaskTypes.name, archivedAt: projectTaskTypes.archivedAt })
    .from(projectTaskTypes)
    .where(inArray(projectTaskTypes.id, unique));
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, archived: r.archivedAt !== null }]));
}

export async function loadTaskViews(
  db: Db,
  viewer: TaskViewer,
  where: SQL[],
  limit = TASK_LIST_CAP + 1,
): Promise<LoadedTask[]> {
  const { rows, visible } = await loadTaskRows(db, viewer, where, limit);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.t.id);

  const [followers, links, files, jobs, requests, permissionsByProject] = await Promise.all([
    db.select().from(ticketFollowers).where(inArray(ticketFollowers.ticketId, ids)),
    // Solo i collegamenti verso task che chi guarda vede: l'id di una task
    // invisibile non esce nemmeno come riferimento (come in `stallsOf`).
    visibleLinksOf(db, ids, visible),
    db
      .select({ id: attachments.id, ticketId: attachments.ticketId, name: attachments.filename, sizeBytes: attachments.sizeBytes })
      .from(attachments)
      .where(and(inArray(attachments.ticketId, ids), isNull(attachments.commentId)))
      .orderBy(asc(attachments.createdAt)),
    db
      .selectDistinctOn([aiJobs.ticketId], { ticketId: aiJobs.ticketId, status: aiJobs.status })
      .from(aiJobs)
      .where(inArray(aiJobs.ticketId, ids))
      .orderBy(aiJobs.ticketId, desc(aiJobs.createdAt)),
    db
      .select({ ticketId: backlogItemTickets.ticketId, itemId: backlogItemTickets.itemId })
      .from(backlogItemTickets)
      .where(and(inArray(backlogItemTickets.ticketId, ids), eq(backlogItemTickets.role, "converted_to"))),
    // I permessi di chi guarda per progetto, in UNA query: servono a `canPlan`.
    projectPermissionsMap(db, viewer),
  ]);
  const group = <T extends { ticketId: string }>(items: T[]) => {
    const map = new Map<string, T[]>();
    for (const item of items) map.set(item.ticketId, [...(map.get(item.ticketId) ?? []), item]);
    return map;
  };
  const followersOf = group(followers);
  // Area 8, F3 (S-9): la conversazione del widget da cui è nata, per «View conversation».
  const supportCodeOf = await supportCodesForTickets(db, ids);
  // Il cliente di progetto (4 dic 2026): UNA query per pagina.
  const clientOf = await clientRefsOf(db, rows.map((r) => r.t.clientId));
  const taskTypeOf = await taskTypeRefsOf(db, rows.map((r) => r.t.taskTypeId));
  // I valori dei campi personalizzati (Sviluppo prodotti, fetta 1c, D5): UNA query per pagina.
  const customFieldsOf = await customFieldValuesFor(db, viewer, ids);
  // Il blocco vero (Sviluppo prodotti, fetta 2, D8): UNA query per lotto.
  const blockedOf = await blockedByOf(db, ids, visible);
  const linksOf = new Map<string, typeof links>();
  for (const l of links) linksOf.set(l.sourceTicketId, [...(linksOf.get(l.sourceTicketId) ?? []), l]);
  const filesOf = group(files);
  const jobOf = new Map(jobs.map((j) => [j.ticketId, j.status]));
  const requestOf = new Map(requests.map((r) => [r.ticketId, r.itemId]));
  // Area 11, F6: «From the doc», la pagina della richiesta d'origine (null a chi non la legge).
  const productOriginOf = await productOriginsForItems(db, viewer, [...new Set(requests.map((r) => r.itemId))]);
  // Chiusure automatiche: «Riapri» sulla task, solo per le task ancora chiuse da una chiusura.
  const closureOf = await latestAppliedClosures(db, "task", rows.filter((r) => r.family === "closed").map((r) => r.t.id));

  const canPlanOf = (task: { projectId: string; assigneeId: string | null; closedAt: Date | null }) => {
    const perms = new Set(permissionsByProject[task.projectId] ?? []);
    return canMove(
      {
        id: "",
        projectId: task.projectId,
        assigneeId: task.assigneeId,
        size: null,
        plannedWeek: null,
        slipCount: 0,
        closedAt: task.closedAt?.toISOString() ?? null,
      },
      { me: viewer.id, others: perms.has("planning.others"), edit: perms.has("tickets.edit"), members: [] },
    );
  };

  return rows.map(({ t, code, family, lastActivityAt, effectiveWeek, slips }) => ({
    family,
    view: {
      id: t.id,
      ticketId: t.id,
      number: t.number,
      code: `${code}-${t.number}`,
      projectId: t.projectId,
      title: t.title,
      description: t.body,
      statusId: t.statusId,
      departmentId: t.departmentId,
      assigneeId: t.assigneeId,
      createdById: t.requestedByUserId,
      followerIds: (followersOf.get(t.id) ?? []).map((f) => f.userId),
      size: sizeFromEffort(t.effort),
      dueDate: t.dueDate,
      startDate: t.startDate,
      blockedBy: blockedOf.get(t.id) ?? null,
      plannedWeek: effectiveWeek ? mondayToIsoWeek(effectiveWeek) : null,
      slipCount: slips,
      milestoneId: t.milestoneId,
      labels: t.labels,
      type: uiTypeOf(t.type),
      priority: t.priority,
      requestId: requestOf.get(t.id) ?? null,
      productOrigin: (() => {
        const itemId = requestOf.get(t.id);
        return itemId ? (productOriginOf.get(itemId) ?? null) : null;
      })(),
      links: (linksOf.get(t.id) ?? []).map((l) => ({ kind: LINK_KIND[l.kind], taskId: l.targetTicketId })),
      attachments: (filesOf.get(t.id) ?? []).map((f) => ({ id: f.id, name: f.name, sizeBytes: f.sizeBytes })),
      manualStall: manualStallOf(t),
      claude: claudeStateOf(jobOf.get(t.id) ?? null),
      createdAt: t.createdAt.toISOString(),
      closedAt: t.closedAt?.toISOString() ?? null,
      lastActivityAt: new Date(lastActivityAt).toISOString(),
      source: SOURCE[t.source],
      occurrences: t.occurrences,
      technical: null,
      assigneeStatus: t.assigneeId ? "active" : null,
      canPlan: canPlanOf(t),
      claudeRun: null,
      supportConversationCode: supportCodeOf.get(t.id) ?? null,
      client: t.clientId ? (clientOf.get(t.clientId) ?? null) : null,
      taskType: t.taskTypeId ? (taskTypeOf.get(t.taskTypeId) ?? null) : null,
      customFields: customFieldsOf.get(t.id) ?? [],
      ...(() => {
        const closure = family === "closed" ? closureOf.get(t.id) : undefined;
        if (!closure) return {};
        const canReopen = (permissionsByProject[t.projectId] ?? []).includes("tickets.edit");
        return { closure: { ...closure, canReopen } };
      })(),
    },
  }));
}

/**
 * Le ferme delle task date, con `stallOf` di `@stubwise/shared` (la stessa
 * regola del prototipo). Le bloccanti contano solo se chi guarda le vede: una
 * task invisibile non entra nemmeno come motivo.
 */
export async function stallsOf(
  db: Db,
  viewer: TaskViewer,
  tasks: readonly StallTask[],
  today: string,
): Promise<Map<string, Stall>> {
  const open = tasks.filter((t) => t.family !== "closed");
  const result = new Map<string, Stall>();
  if (open.length === 0) return result;
  const ids = open.map((t) => t.view.id);
  const visible = await visibleTasksCondition(db, viewer);

  // Revisione 8–9 (M-12): le tre letture a lotti (il tetto dei parametri) e
  // raggruppate per task in una Map: niente `filter` per task (quadratico).
  const decisions: { ticketId: string; askedOfId: string; createdAt: Date }[] = [];
  const questions: { ticketId: string; since: Date }[] = [];
  const blockers: { targetId: string; id: string; family: StatusFamily; since: Date }[] = [];
  for (const chunk of batches(ids)) {
    const [d, q, b] = await Promise.all([
      db
        .select({
          ticketId: decisionRequests.ticketId,
          askedOfId: decisionRequests.askedOfUserId,
          createdAt: decisionRequests.createdAt,
        })
        .from(decisionRequests)
        .where(and(inArray(decisionRequests.ticketId, chunk), isNull(decisionRequests.answeredAt), isNull(decisionRequests.withdrawnAt))),
      // La domanda `ask_user` aperta di un job fermo ad aspettarla (la stessa
      // sorgente di `GET /api/tickets/:id/questions`).
      db
        .select({ ticketId: agentQuestions.ticketId, since: sql<Date>`min(${agentQuestions.askedAt})` })
        .from(agentQuestions)
        .innerJoin(aiJobs, eq(aiJobs.id, agentQuestions.jobId))
        .where(and(inArray(agentQuestions.ticketId, chunk), isNull(agentQuestions.answeredAt), eq(aiJobs.status, "awaiting_input")))
        .groupBy(agentQuestions.ticketId),
      db
        .select({
          targetId: ticketLinks.targetTicketId,
          id: tickets.id,
          family: projectStatuses.family,
          since: tickets.updatedAt,
        })
        .from(ticketLinks)
        .innerJoin(tickets, eq(tickets.id, ticketLinks.sourceTicketId))
        .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
        .where(and(inArray(ticketLinks.targetTicketId, chunk), eq(ticketLinks.kind, "blocks"), ...(visible ? [visible] : [])))
        .orderBy(asc(ticketLinks.createdAt)),
    ]);
    decisions.push(...d);
    questions.push(...(q as { ticketId: string; since: Date }[]));
    blockers.push(...b);
  }
  const thresholds = await db
    .select({ id: projects.id, activeDays: projects.stallActiveDays, todoDays: projects.stallTodoDays })
    .from(projects)
    .where(inArray(projects.id, [...new Set(open.map((t) => t.view.projectId))]));
  const thresholdsOf = new Map(thresholds.map((p) => [p.id, { activeDays: p.activeDays, todoDays: p.todoDays }]));
  const group = <T,>(items: readonly T[], key: (x: T) => string) => {
    const m = new Map<string, T[]>();
    for (const x of items) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
    return m;
  };
  const decisionsOf = group(decisions, (d) => d.ticketId);
  const questionOf = new Map(questions.map((q) => [q.ticketId, q.since] as const));
  const blockersOf = group(blockers, (b) => b.targetId);
  // Il blocco EREDITATO (Sviluppo prodotti, fetta 2, D2/D8): dopo i diretti, il bloccante aperto di un antenato, se chi guarda lo vede.
  const inherited = await blockedByOf(db, ids, visible);
  for (const [id, b] of inherited) {
    if (b.taskId && !(blockersOf.get(id) ?? []).some((x) => x.id === b.taskId)) blockersOf.set(id, [...(blockersOf.get(id) ?? []), { targetId: id, id: b.taskId, family: "todo", since: new Date(0) }]);
  }

  for (const { view, family } of open) {
    const since = questionOf.get(view.id);
    const stall = stallOf(
      {
        id: view.id,
        assigneeId: view.assigneeId,
        manualStall: view.manualStall,
        links: view.links,
        lastActivityAt: view.lastActivityAt,
        plannedWeek: view.plannedWeek,
        slipCount: view.slipCount,
      },
      {
        family,
        openDecisions: (decisionsOf.get(view.id) ?? []).map((d) => ({ askedOfId: d.askedOfId, createdAt: d.createdAt.toISOString() })),
        claudeQuestionSince: since ? new Date(since).toISOString() : null,
        blockers: (blockersOf.get(view.id) ?? []).map((b) => ({ id: b.id, family: b.family, since: b.since.toISOString() })),
        thresholds: thresholdsOf.get(view.projectId) ?? { activeDays: 7, todoDays: 14 },
      },
      today,
    );
    if (stall) result.set(view.id, stall);
  }
  return result;
}
