import {
  aiModelSettings,
  aiProviders,
  automations,
  changeLog,
  alertSubscriptions,
  gitAccounts,
  googleWorkspaces,
  instanceSettings,
  outgoingWebhooks,
  projectMembers,
  projects,
  workspaces,
  attachments,
  backlogItems,
  claudeActionGroups,
  claudeActions,
  comments,
  customFieldValues,
  milestoneEvents,
  milestones,
  taskFilters,
  ticketEvents,
  ticketFollowers,
  tickets,
  type Db,
} from "@stubwise/db";
import { latestVersion } from "../automations/model.js";
import { membersLock } from "../services/roles.js";
import { automationStamp } from "./catalog-automations.js";
import type { ClaudeActionFn } from "@stubwise/shared";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { SessionUser } from "../auth/session.js";
import { reauthOf, type ActionObject } from "./catalog.js";
import type { ActionEffects } from "./effects.js";
import { executeGroup, inverseAsksConfirmation, RECLASSIFIED, type ExecuteResult, type PlannedAction } from "./execute.js";

/**
 * «Annulla» di un gruppo eseguito da Claude (chat, fetta 3), le regole del
 * prototipo (`data/claude/actions.ts`):
 * - solo chi l'ha chiesto, una volta;
 * - solo se OGNI azione ha un inverso;
 * - solo se nessuno ha scritto DOPO sugli stessi oggetti (`changed_after`):
 *   una scrittura che non sia del gruppo stesso;
 * - gli inversi girano in ordine inverso, coi permessi di ADESSO, tutti o
 *   nessuno, col segno «via Claude» (e `undo_of_group_id`);
 * - un inverso che avviserebbe altre persone non parte da solo: diventa una
 *   scheda B da confermare (`needs_confirmation`).
 */

export type UndoState =
  | { state: "available"; inverses: PlannedAction[] }
  | { state: "changed_after"; byUserId: string | null }
  | { state: "not_undoable" }
  | { state: "undone" }
  | { state: "not_yours" }
  | { state: "not_found" };

type Group = typeof claudeActionGroups.$inferSelect;
const CHANGED_AFTER = "changed_after";

/**
 * `executed_at` del gruppo letto in SQL, non dal JS: il DB tiene i
 * microsecondi, un `Date` solo i millisecondi, e le righe scritte nella STESSA
 * transazione del gruppo (lo stesso `now()`) sembrerebbero «dopo».
 */
const executedAtOf = (group: Group) =>
  sql`(select ${claudeActionGroups.executedAt} from ${claudeActionGroups} where ${claudeActionGroups.id} = ${group.id})`;

/** La prima scrittura sugli oggetti del gruppo dopo di lui, che non sia sua. `undefined`: nessuna. */
async function laterChangeOf(
  db: Db,
  group: Group,
  actionIds: string[],
  objects: ActionObject[],
): Promise<{ byUserId: string | null } | undefined> {
  // Richieste e filtri: il loro `updated_at` è andato oltre quello scritto
  // dall'azione (`stamp`). Chi l'ha cambiato non si sa: `byUserId` null.
  for (const o of objects) {
    if ((o.kind !== "request" && o.kind !== "filter") || !o.stamp) continue;
    const table = o.kind === "request" ? backlogItems : taskFilters;
    const [row] = await db.select({ at: table.updatedAt }).from(table).where(eq(table.id, o.id));
    if (row && row.at.toISOString() > o.stamp) return { byUserId: null };
  }
  // Area 10, F2: una bozza di automazione — la sua ultima versione non è più
  // quella che Claude ha lasciato (un altro salvataggio, una pubblicazione, o
  // non c'è più). Chi l'ha salvata dopo lo dice la versione.
  for (const o of objects) {
    if (o.kind !== "automation" || !o.stamp) continue;
    if ((await automationStamp(db, o.id)) !== o.stamp) {
      const last = await latestVersion(db, o.id);
      return { byUserId: last?.savedBy ?? null };
    }
  }
  // Le iscrizioni (S7): la riga di chi ha chiesto, riscritta dopo (dalle
  // Preferenze, «Copia da», «Silenzia») o tolta (ritorno al default). Solo lui
  // le scrive.
  for (const o of objects) {
    if (o.kind !== "subscription" || !o.stamp || !o.projectId || !o.type) continue;
    const [row] = await db
      .select({ at: alertSubscriptions.updatedAt })
      .from(alertSubscriptions)
      .where(
        and(
          eq(alertSubscriptions.userId, group.requesterId),
          eq(alertSubscriptions.projectId, o.projectId),
          eq(alertSubscriptions.alertType, o.type),
        ),
      );
    // Riscritta dopo, o riportata al default (la riga non c'è più).
    if (!row || row.at.toISOString() > o.stamp) return { byUserId: group.requesterId };
  }
  // Area 9, F7: gli oggetti dell'area 9 (membri…) non hanno un `updated_at`, ma
  // ogni loro scrittura lascia una voce nel registro sul loro soggetto: una
  // voce arrivata DOPO l'istante della scrittura di Claude (`stamp`, ai
  // microsecondi) vuol dire che qualcuno ci ha scritto.
  for (const o of objects) {
    if ((o.kind !== "member" && o.kind !== "project" && o.kind !== "setting" && o.kind !== "workspace") || !o.stamp) continue;
    const [later] = await db
      .select({ by: changeLog.actorUserId })
      .from(changeLog)
      .where(
        and(
          eq(changeLog.subjectKind, o.subjectKind ?? o.kind),
          o.id ? eq(changeLog.subjectId, o.id) : undefined,
          o.projectId ? eq(changeLog.projectId, o.projectId) : undefined,
          sql`${changeLog.at} > ${o.stamp}::timestamptz`,
          o.changeTypes ? inArray(changeLog.type, [...o.changeTypes]) : undefined,
          // Le voci delle altre azioni del gruppo (stessa transazione, dopo lo `stamp` di questa) non contano.
          actionIds.length > 0 ? or(isNull(changeLog.viaClaudeActionId), notInArray(changeLog.viaClaudeActionId, actionIds)) : undefined,
        ),
      )
      .limit(1);
    if (later) return { byUserId: later.by };
  }
  // Sviluppo prodotti, fetta 1d (review della #218, B3, decisione di 46): un traguardo con valori CONFERMATI dei
  // campi o con una storia è stato toccato dopo da qualcuno; eliminarlo («Annulla» di
  // `createMilestone`) li porterebbe via in cascata. Claude non scrive valori: ogni riga è d'altri.
  const milestoneIds = objects.filter((o) => o.kind === "milestone").map((o) => o.id);
  if (milestoneIds.length > 0) {
    const [event] = await db
      .select({ by: milestoneEvents.actorId })
      .from(milestoneEvents)
      .where(inArray(milestoneEvents.milestoneId, milestoneIds))
      .orderBy(asc(milestoneEvents.createdAt))
      .limit(1);
    if (event) return { byUserId: event.by };
    const [value] = await db
      .select({ by: customFieldValues.updatedByUserId })
      .from(customFieldValues)
      .where(and(inArray(customFieldValues.milestoneId, milestoneIds), isNotNull(customFieldValues.value)))
      .limit(1);
    if (value) return { byUserId: value.by };
  }
  const taskIds = objects.filter((o) => o.kind === "task").map((o) => o.id);
  if (taskIds.length === 0) return undefined;
  // Un allegato o un follower arrivati dopo: un «Annulla» li porterebbe via.
  const [attachment] = await db
    .select({ by: attachments.uploaderId })
    .from(attachments)
    .where(and(inArray(attachments.ticketId, taskIds), gt(attachments.createdAt, executedAtOf(group))))
    .limit(1);
  if (attachment) return { byUserId: attachment.by };
  const [follower] = await db
    .select({ by: ticketFollowers.userId })
    .from(ticketFollowers)
    .where(and(inArray(ticketFollowers.ticketId, taskIds), gt(ticketFollowers.createdAt, executedAtOf(group))))
    .limit(1);
  if (follower) return { byUserId: follower.by };
  const notOurs = (column: typeof ticketEvents.viaClaudeActionId | typeof comments.viaClaudeActionId) =>
    actionIds.length > 0 ? or(isNull(column), notInArray(column, actionIds)) : undefined;
  const [event] = await db
    .select({ by: ticketEvents.actorId })
    .from(ticketEvents)
    .where(
      and(
        inArray(ticketEvents.ticketId, taskIds),
        gt(ticketEvents.createdAt, executedAtOf(group)),
        notOurs(ticketEvents.viaClaudeActionId),
      ),
    )
    .orderBy(asc(ticketEvents.createdAt))
    .limit(1);
  if (event) return { byUserId: event.by };
  const [comment] = await db
    .select({ by: comments.authorId })
    .from(comments)
    .where(
      and(inArray(comments.ticketId, taskIds), gt(comments.createdAt, executedAtOf(group)), notOurs(comments.viaClaudeActionId)),
    )
    .orderBy(asc(comments.createdAt))
    .limit(1);
  if (comment) return { byUserId: comment.by };
  // Le task: il loro `updated_at` è andato oltre quello letto a fine gruppo,
  // dentro la sua transazione (`stamp`, review della fetta 3). Copre le
  // scritture che non lasciano storia né commenti (scadenza, stallo manuale…):
  // la sola esecuzione di Claude non la fa sembrare cambiata dopo.
  for (const o of objects) {
    if (o.kind !== "task" || !o.stamp) continue;
    const [row] = await db.select({ at: tickets.updatedAt }).from(tickets).where(eq(tickets.id, o.id));
    if (row && row.at.toISOString() > o.stamp) return { byUserId: null };
  }
  return undefined;
}

/**
 * Le righe degli oggetti che «Annulla» giudica dal registro, bloccate FOR
 * UPDATE: il progetto, il membro, le impostazioni d'istanza (`instance_settings`
 * e la riga dell'oggetto: modello, account AI, account git, Google, webhook).
 * Un riordino degli account (`id` vuoto) li blocca tutti.
 */
async function lockLoggedSubjects(tx: Db, objects: readonly ActionObject[]): Promise<void> {
  const lock = (table: PgTable, where: SQL | undefined) => tx.execute(sql`select 1 from ${table} where ${where ?? sql`true`} for update`);
  for (const o of objects) {
    // NO KEY UPDATE, come `patchProject`: mette in fila i salvataggi senza fermare chi inserisce righe che referenziano il progetto (un membro).
    if (o.kind === "project") await tx.execute(sql`select 1 from ${projects} where ${eq(projects.id, o.id)} for no key update`);
    else if (o.kind === "member" && o.projectId) {
      // Revisione del lotto 1: PRIMA l'advisory dei membri del progetto, come le scritture a mano
      // (`setMemberRole`, `removeMember`…), poi la riga; al contrario le due si aspettano a vicenda (40P01).
      await tx.execute(membersLock(o.projectId));
      await lock(projectMembers, and(eq(projectMembers.projectId, o.projectId), eq(projectMembers.userId, o.id)));
    } else if (o.kind === "workspace" && o.workspaceId) {
      // Workspace (D14): la riga della workspace, come le sue scritture (`lockedWorkspace`).
      await lock(workspaces, eq(workspaces.id, o.workspaceId));
    } else if (o.kind === "setting") {
      await lock(instanceSettings, eq(instanceSettings.id, 1));
      if (o.subjectKind === "ai_settings" && o.id && o.id !== "automation") await lock(aiModelSettings, sql`${aiModelSettings.operation} = ${o.id}`);
      // Tutti gli account (un riordino): in ordine di id, come `otherEnabled` (revisione del lotto 1).
      else if (o.subjectKind === "provider") await tx.execute(sql`select 1 from ${aiProviders} where ${o.id ? eq(aiProviders.id, o.id) : sql`true`} order by ${aiProviders.id} for update`);
      else if (o.subjectKind === "git_account" && o.id) await lock(gitAccounts, eq(gitAccounts.id, o.id));
      else if (o.subjectKind === "google_app" && o.id) await lock(googleWorkspaces, eq(googleWorkspaces.id, o.id));
      else if (o.subjectKind === "webhook" && o.id) await lock(outgoingWebhooks, eq(outgoingWebhooks.id, o.id));
    }
  }
}

/** Lo stato di «Annulla» di un gruppo per chi guarda, coi dati di adesso. */
export async function undoStateOf(db: Db, viewerId: string, groupId: string): Promise<UndoState> {
  const [group] = await db.select().from(claudeActionGroups).where(eq(claudeActionGroups.id, groupId));
  if (!group) return { state: "not_found" };
  if (group.requesterId !== viewerId) return { state: "not_yours" };
  if (group.undoneAt) return { state: "undone" };
  const actions = await db
    .select()
    .from(claudeActions)
    .where(eq(claudeActions.groupId, groupId))
    .orderBy(desc(claudeActions.seq));
  if (actions.length === 0 || actions.some((a) => a.inverse === null)) return { state: "not_undoable" };
  const later = await laterChangeOf(
    db,
    group,
    actions.map((a) => a.id),
    actions.flatMap((a) => a.objects as ActionObject[]),
  );
  if (later) return { state: "changed_after", byUserId: later.byUserId };
  return {
    state: "available",
    // Area 9, F7 (0195): ogni inverso dice quale azione annulla (il registro lo porta).
    inverses: actions.map((a) => ({ fn: a.inverse!.fn as ClaudeActionFn, args: a.inverse!.args, undoOfActionId: a.id })),
  };
}

export type UndoResult =
  | { ok: true; kind: "undone"; groupId: string }
  | { ok: true; kind: "needs_confirmation"; inverses: PlannedAction[]; notified: string[] }
  | { ok: false; error: Exclude<UndoState["state"], "available"> }
  | { ok: false; error: "refused"; failure: Extract<ExecuteResult, { ok: false }>["failure"] };

/**
 * «Annulla»: le regole rilette adesso; gli inversi prima a secco (chi
 * avviserebbero), poi davvero se non avvisano nessuno — altrimenti chi chiama
 * ne fa una scheda (`needs_confirmation`). `confirmed`: la scheda è già stata
 * confermata, si esegue comunque.
 */
export async function undoGroup(
  db: Db,
  user: SessionUser,
  groupId: string,
  opts: { confirmed?: boolean; effects?: ActionEffects } = {},
): Promise<UndoResult> {
  const state = await undoStateOf(db, user.id, groupId);
  if (state.state !== "available") return { ok: false, error: state.state };
  const [group] = await db.select().from(claudeActionGroups).where(eq(claudeActionGroups.id, groupId));
  const sessionId = group!.sessionId;
  if (!sessionId) return { ok: false, error: "not_found" };
  if (!opts.confirmed) {
    const dry = await executeGroup(db, user, { sessionId, actions: state.inverses, undoOfGroupId: groupId, dryRun: true });
    if (!dry.ok) return { ok: false, error: "refused", failure: dry.failure };
    // Come `undoAsks` del prototipo: un inverso che avviserebbe qualcuno, o che
    // farebbe ripartire il lavoro di Claude (riassegnarlo), è una scheda.
    // Area 9, F7: un inverso C (togliere o rimettere un membro…) chiede SEMPRE
    // una scheda, e la sua conferma la riconferma: un «Annulla» diretto
    // scavalcherebbe la riconferma.
    // Lotto 10, voce 1: la riconferma decisa per campo (`reauthOf`: un inverso di
    // `saveStorage` che rimette un altro endpoint o bucket la chiede).
    if (inverseAsksConfirmation(dry) || (await Promise.all(state.inverses.map((a) => reauthOf(db, a.fn, a.args)))).some(Boolean)) {
      return { ok: true, kind: "needs_confirmation", inverses: state.inverses, notified: dry.notified };
    }
  }
  // Una volta sola: si RECLAMA la riga prima degli inversi (due «Annulla»
  // insieme: uno solo passa); se gli inversi falliscono, la riga torna libera.
  const claimed = await db
    .update(claudeActionGroups)
    .set({ undoneAt: new Date(), undoneBy: user.id })
    .where(and(eq(claudeActionGroups.id, groupId), isNull(claudeActionGroups.undoneAt)))
    .returning({ id: claudeActionGroups.id });
  if (claimed.length === 0) return { ok: false, error: "undone" };
  const objects = (
    await db.select({ objects: claudeActions.objects, id: claudeActions.id }).from(claudeActions).where(eq(claudeActions.groupId, groupId))
  );
  const done = await executeGroup(db, user, {
    sessionId,
    actions: state.inverses,
    undoOfGroupId: groupId,
    ...(opts.effects ? { effects: opts.effects } : {}),
    // Dentro la transazione degli inversi (review della fetta 3): si bloccano
    // le task toccate e si riguarda `changed_after`; senza conferma, un inverso
    // che chiederebbe conferma si ferma (la scheda la fa chi chiama).
    ...(opts.confirmed ? {} : { expectQuietUndo: true }),
    guard: async (tx) => {
      const all = objects.flatMap((r) => r.objects as ActionObject[]);
      const taskIds = all.filter((o) => o.kind === "task").map((o) => o.id);
      if (taskIds.length > 0) {
        await tx.execute(sql`select id from ${tickets} where ${inArray(tickets.id, taskIds)} for update`);
      }
      // Area 10, F2 (review I1): una bozza di automazione si blocca come una
      // task, PRIMA di guardare `changed_after`: una pubblicazione concorrente
      // (che prende lo stesso lock) aspetta, o è già passata e lo stamp lo dice.
      // Sviluppo prodotti, fetta 1d (B3): il traguardo `FOR NO KEY UPDATE`, lo stesso lock della scrittura dei suoi
      // valori: una scrittura in corso finisce prima (e si vede), una che arriva dopo aspetta.
      const milestoneIds = all.filter((o) => o.kind === "milestone").map((o) => o.id);
      if (milestoneIds.length > 0) {
        await tx.execute(sql`select id from ${milestones} where ${inArray(milestones.id, milestoneIds)} order by id for no key update`);
      }
      const automationIds = all.filter((o) => o.kind === "automation").map((o) => o.id);
      if (automationIds.length > 0) {
        await tx.execute(sql`select id from ${automations} where ${inArray(automations.id, automationIds)} for update`);
      }
      // Registro, area 9: gli oggetti senza `updated_at` (membri, progetti,
      // impostazioni) si giudicano dal registro. Si blocca prima la loro riga:
      // una scrittura a mano in corso finisce prima (e la sua voce si vede), una
      // che arriva dopo aspetta l'inverso.
      await lockLoggedSubjects(tx, all);
      const later = await laterChangeOf(tx, group!, objects.map((r) => r.id), all);
      return later ? { code: "conflict", index: 0, permission: null, projectId: null, message: CHANGED_AFTER } : null;
    },
  });
  if (!done.ok) {
    await db.update(claudeActionGroups).set({ undoneAt: null, undoneBy: null }).where(eq(claudeActionGroups.id, groupId));
    if (done.failure.code === "conflict" && done.failure.message === RECLASSIFIED) {
      return { ok: true, kind: "needs_confirmation", inverses: state.inverses, notified: [] };
    }
    if (done.failure.code === "conflict" && done.failure.message === CHANGED_AFTER) {
      return { ok: false, error: "changed_after" };
    }
    return { ok: false, error: "refused", failure: done.failure };
  }
  return { ok: true, kind: "undone", groupId: done.groupId };
}
