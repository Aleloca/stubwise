import { randomUUID } from "node:crypto";
import {
  automationEffects,
  automationRuns,
  automations,
  automationVersions,
  users,
  backlogItems,
  clientProjectLinks,
  createMilestone,
  createRequestItem,
  insertTicketLink,
  mailOutgoing,
  milestones,
  projects,
  tickets,
  type Db,
  type LinkRefusal,
} from "@stubwise/db";
import { automationMailboxOf, automationOwnerInScope, createTicket, CustomFieldValueError, loadPlanWorld, loadTaskRefs, milestoneNameTaken, projectPermissionsOfUser, publishNotification, writeFieldValuesTx } from "@stubwise/notifications";
import {
  clientKeyOf,
  eventIsUntrusted,
  failed,
  initialState,
  planStartAutomation,
  render,
  runLimitFailure,
  type AutomationFlow,
  type StartTarget,
  MAIL_OUTGOING_CHANNEL,
  PROJECT_NOT_FOUND,
  planEmail,
  planMilestone,
  planNotify,
  planRequest,
  planTask,
  sameConversation,
  type ActionEffect,
  type Automation,
  type CustomFieldValue,
  type EffectOutcome,
  type EffectRequest,
} from "@stubwise/shared";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { ancestorsOf, MAX_ACTIVE_RUNS } from "./consumer.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * L'UNICO ESECUTORE DEGLI EFFETTI delle automazioni nel worker (area 7,
 * fetta 1; la specifica è `data/automations/effects.ts` del prototipo). Il
 * motore chiede (`EffectRequest`), questo modulo fa — con le scritture di
 * oggi (`createTicket` e `publishNotification` di `@stubwise/notifications`,
 * `createMilestone` e `createRequestItem` di `@stubwise/db`), a nome del PROPRIETARIO e coi suoi
 * permessi, ricontrollati a OGNI effetto dai piani condivisi (`plans.ts`) —
 * e risponde con l'input che rientra nel motore.
 *
 * - IDEMPOTENZA: un effetto per passo e giro (`automation_effects`, chiave
 *   `<run>:<path>:<round>`), scritto nella STESSA transazione della scrittura.
 *   Un passo rifatto (riavvio a metà, lease scaduto) ritrova l'effetto e
 *   risponde come la prima volta, senza duplicare.
 * - ORIGINE: la transazione imposta `stubwise.automation_run_id`, così gli
 *   eventi che la scrittura genera (i trigger della 0169) portano
 *   l'esecuzione e la catena si ferma da lì.
 * - Gli effetti fuori dalla fetta 1 (email, avvio di un'altra, Claude, il
 *   progetto del cliente) non si eseguono: `not_available`. La validazione
 *   impedisce già di pubblicarli; questo è il fondo.
 *
 * Gli errori sono codici macchina; la prosa sta solo nel `reason` della riga.
 */

export interface EffectEnv {
  db: Db;
  runId: string;
  runNumber: number;
  /** Come la leggono i piani: `projectId` e `ownerId` contano. */
  automation: Pick<Automation, "id" | "code" | "name" | "projectId" | "ownerId">;
  /** L'«adesso» dell'esecuzione (ISO). */
  now: string;
  /** La casella scelta all'accensione (area 7, F2): l'id, e l'indirizzo per le frasi. */
  mailbox?: { accountId: string | null; address: string | null };
}

/**
 * Un'email in volo (area 7, F2): l'invio trattenuto è scritto, il mittente
 * della Posta non l'ha ancora mandato. L'esecutore riprova più tardi; il
 * passo non si riesegue (`inFlight` nel cursore).
 */
export interface EffectPending {
  pending: true;
}

/** Il giro di un passo: la fetta 1 non ripete i passi (`repeatUntil` è della F2). */
const ROUND = 0;

export const effectKey = (runId: string, path: string, round = ROUND): string => `${runId}:${path}:${round}`;

const done = (codes: string[], projectId?: string, reason?: string): EffectOutcome => ({
  input: { kind: "effect_result", ok: true, codes, ...(reason ? { reason } : {}) },
  ...(projectId ? { projectId } : {}),
});

const notAvailable = (): EffectOutcome =>
  failed("not_available", { code: "notAvailable" }, "Questo passo non è ancora disponibile: non è stato eseguito.");

const noOwner = (): EffectOutcome =>
  failed("permission_lost", { code: "noOwner" }, "Permesso perso: l'automazione non ha un proprietario.");

/** F4: il proprietario di una generale non ha più `automations.general.manage` (ricontrollato a ogni effetto). */
const generalLost = (): EffectOutcome =>
  failed("permission_lost", { code: "generalLost" }, "Permesso perso: il proprietario non gestisce più le automazioni generali.");

/** Le persone e i reparti che un'azione nomina (il mondo li carica). */
function namedIn(eff: ActionEffect): { personIds: string[]; departmentIds: string[] } {
  const personIds: string[] = [];
  const departmentIds: string[] = [];
  for (const who of [(eff.args as { assignee?: unknown }).assignee, (eff.args as { who?: unknown }).who]) {
    if (!who || typeof who !== "object") continue;
    if ("personId" in who && typeof who.personId === "string") personIds.push(who.personId);
    if ("departmentId" in who && typeof who.departmentId === "string") departmentIds.push(who.departmentId);
  }
  return { personIds, departmentIds };
}

async function projectCode(tx: Tx, projectId: string): Promise<string> {
  const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  return p?.code ?? "";
}

/**
 * Il progetto «del cliente» (F4, S5): la riga della tabella cliente → progetto
 * con la chiave normalizzata (`clientKeyOf`, la stessa della scrittura).
 * Fuori tabella, o un progetto che il PROPRIETARIO non vede (R-G5: vale come
 * non trovato), il motore si ferma su «scegli il progetto» (`waiting_project`).
 * Il cliente arriva dall'evento (può essere un campo non fidato di un
 * webhook): sceglie solo FRA le righe della tabella, che cura chi gestisce le
 * integrazioni, mai un progetto qualunque.
 */
async function resolveClientProject(eff: Extract<EffectRequest, { kind: "resolve_project" }>, env: EffectEnv): Promise<EffectOutcome> {
  const owner = env.automation.ownerId;
  if (!owner) return noOwner();
  const notFound: EffectOutcome = { input: { kind: "effect_result", ok: false, error: PROJECT_NOT_FOUND } };
  const key = clientKeyOf(eff.clientKey);
  if (!key) return notFound;
  const [link] = await env.db.select({ projectId: clientProjectLinks.projectId }).from(clientProjectLinks).where(eq(clientProjectLinks.clientKey, key));
  if (!link || !(await projectPermissionsOfUser(env.db, owner, link.projectId))) return notFound;
  return { input: { kind: "project_chosen", projectId: link.projectId }, projectId: link.projectId };
}

const OPEN_RUN_STATUSES = ["running", "waiting_approval", "waiting_project", "suspended"] as const;

/**
 * «Avvia un'altra automazione» (F4, S6; `startAutomation` del prototipo).
 * Coi permessi del PROPRIETARIO di chi avvia, ricontrollati a ogni effetto
 * (`planStartAutomation` di shared): l'altra esiste e lui la vede, la può
 * gestire (R-J21), è accesa, non è già nella catena (niente cicli) e la catena
 * non è a `CHAIN_MAX`. La figlia riceve l'EVENTO della madre (come nel
 * prototipo), nasce `running` (la muove l'esecutore) e porta la catena
 * (`parent_run_id`). R-J13 lungo la catena: se l'evento viene da un'email, la
 * figlia porta la casella d'ORIGINE (`mail_origin_account_id`), e la posta
 * la legge solo il proprietario di quella — anche se la figlia è di un altro.
 * Un passo rifatto non crea una seconda figlia (`automation_effects`, `run`).
 */
async function executeStart(eff: ActionEffect, env: EffectEnv): Promise<EffectOutcome> {
  const owner = env.automation.ownerId;
  if (!owner) return noOwner();
  const key = effectKey(env.runId, eff.path);
  return env.db.transaction(async (tx) => {
    const [prev] = await tx.select().from(automationEffects).where(eq(automationEffects.idempotencyKey, key));
    if (prev) return { input: { kind: "effect_result" as const, ok: true, codes: await codesOf(tx, prev.kind, prev.objectId) } };
    const targetId = (eff.args as { automationId?: unknown }).automationId;
    const [target] =
      typeof targetId === "string" && /^[0-9a-f-]{36}$/i.test(targetId) ? await tx.select().from(automations).where(eq(automations.id, targetId)).for("update") : [];
    let facts: StartTarget | null = null;
    if (target) {
      const perms = target.projectId ? await projectPermissionsOfUser(tx, owner, target.projectId) : null;
      const general = target.projectId === null && (await automationOwnerInScope(tx, owner, null));
      facts = {
        id: target.id,
        name: target.name,
        status: target.status,
        visibleToOwner: target.projectId === null ? general : perms !== null,
        manageableByOwner: target.projectId === null ? general : perms?.has("automations.manage") === true,
      };
    }
    const chain = (await ancestorsOf(tx, env.runId)).map((r) => r.automationId);
    const [ownerRow] = await tx.select({ name: users.displayName, email: users.email }).from(users).where(eq(users.id, owner));
    const p = planStartAutomation(facts, ownerRow?.name ?? ownerRow?.email ?? "", chain);
    if (!p.ok) return p.outcome;
    const t = target!;
    const [version] = await tx
      .select({ n: automationVersions.n, flow: automationVersions.flow })
      .from(automationVersions)
      .where(and(eq(automationVersions.automationId, t.id), sql`${automationVersions.publishedAt} is not null`))
      .orderBy(desc(automationVersions.n))
      .limit(1);
    if (!version) return failed("automation_not_active", { code: "automationNotActive", params: { name: t.name } }, `«${t.name}» non è attiva: non è partita.`);
    const [counts] = await tx
      .select({
        open: sql<number>`count(*) filter (where ${inArray(automationRuns.status, [...OPEN_RUN_STATUSES])})::int`,
        last: sql<number>`coalesce(max(${automationRuns.n}), 0)::int`,
      })
      .from(automationRuns)
      .where(eq(automationRuns.automationId, t.id));
    // Il tetto delle esecuzioni non finite: lo stesso del consumatore (review F4, minore).
    if ((counts?.open ?? 0) >= MAX_ACTIVE_RUNS) return runLimitFailure(t.name);
    const [parent] = await tx
      .select({
        event: automationRuns.event,
        mailboxAccountId: automationRuns.mailboxAccountId,
        mailOriginAccountId: automationRuns.mailOriginAccountId,
        eventUntrusted: automationRuns.eventUntrusted,
        parentFlow: automationVersions.flow,
      })
      .from(automationRuns)
      .innerJoin(automationVersions, and(eq(automationVersions.automationId, automationRuns.automationId), eq(automationVersions.n, automationRuns.version)))
      .where(eq(automationRuns.id, env.runId));
    const event = (parent?.event ?? {}) as Record<string, unknown>;
    const parentFlow = parent?.parentFlow as AutomationFlow | undefined;
    // Review F4: dall'INIZIO della madre, non dalla forma dell'evento (un webhook può avere un campo `email`).
    // La posta d'origine: quella che la madre portava già, o la sua casella se la madre partiva da un'email.
    const parentFromMail = parentFlow?.trigger.kind === "stubwise" && parentFlow.trigger.event === "mail_received";
    const mailOrigin = parent?.mailOriginAccountId ?? (parentFromMail ? (parent?.mailboxAccountId ?? null) : null);
    // L'evento della figlia è non fidato per intero se lo era quello della madre (sorgente, email, supporto, o a sua volta figlia).
    const eventUntrusted = parent?.eventUntrusted === true || (parentFlow !== undefined && eventIsUntrusted(parentFlow));
    const flow = version.flow as AutomationFlow;
    const titled = initialState(flow, env.now);
    titled.event = event;
    const n = (counts?.last ?? 0) + 1;
    const [child] = await tx
      .insert(automationRuns)
      .values({
        automationId: t.id,
        n,
        version: version.n,
        title: render(titled, flow.titleTemplate).trim() || t.name,
        status: "running",
        event,
        origin: "automation",
        parentRunId: env.runId,
        startedBy: owner,
        mailboxAccountId: t.mailboxAccountId,
        mailOriginAccountId: mailOrigin,
        eventUntrusted,
        projectIds: t.projectId ? [t.projectId] : [],
        startedAt: sql`clock_timestamp()`,
        dueAt: sql`now()`,
      })
      .returning({ id: automationRuns.id });
    await tx.insert(automationEffects).values({ runId: env.runId, path: eff.path, round: ROUND, idempotencyKey: key, kind: "run", objectId: child!.id });
    return done([`${t.code} #${n}`]);
  });
}

/**
 * Un rifiuto dentro la transazione di un effetto (Sviluppo prodotti, fetta 4.1, D6): lanciato,
 * annulla tutto (anche la task appena creata); `executeEffect` lo rende come
 * l'esito del passo.
 */
class Refused extends Error {
  constructor(readonly outcome: EffectOutcome) {
    super("refused");
  }
}

/** Il rifiuto di un legame, nelle parole del registro. */
function linkRefusal(error: LinkRefusal): EffectOutcome {
  if (error === "link_cycle") return failed("link_cycle", { code: "linkCycle" }, "Il legame farebbe aspettare le task l'una dall'altra in un giro.");
  if (error === "second_parent") return failed("invalid_input", { code: "secondParent" }, "La task ha già un padre.");
  return failed("invalid_input", { code: "invalidInput", params: { message: error } }, `Dati non validi per il passo (${error}).`);
}

/** Aggiunge all'esito i dati in uscita del passo (D2). */
function withFields(outcome: EffectOutcome, fields: Record<string, unknown>): EffectOutcome {
  return outcome.input.kind === "effect_result" ? { ...outcome, input: { ...outcome.input, fields } } : outcome;
}

/** I dati di una task creata, come li scrive un «crea task» con un nome (`TASK_OUTPUT_FIELDS`). */
async function taskOutputs(tx: Tx, ticketId: string): Promise<Record<string, unknown>> {
  const [t] = await tx
    .select({ number: tickets.number, title: tickets.title, startDate: tickets.startDate, dueDate: tickets.dueDate, milestoneId: tickets.milestoneId, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(eq(tickets.id, ticketId));
  if (!t) return {};
  return { id: ticketId, codice: `${t.code}-${t.number}`, titolo: t.title, inizio: t.startDate ?? "", scadenza: t.dueDate ?? "", "traguardo.id": t.milestoneId ?? "" };
}

/** Esegue un effetto a nome del proprietario e restituisce l'input da rimettere nel motore. */
export async function executeEffect(eff: EffectRequest, env: EffectEnv): Promise<EffectOutcome | EffectPending> {
  if (eff.kind === "claude") return notAvailable();
  // F4: una generale agisce solo finché il proprietario ha il permesso d'istanza (prima di ogni effetto, email compresa).
  if (env.automation.projectId === null && env.automation.ownerId && !(await automationOwnerInScope(env.db, env.automation.ownerId, null))) return generalLost();
  if (eff.kind === "resolve_project") return resolveClientProject(eff, env);
  if (eff.kind === "sendEmail") return executeEmail(eff, env);
  if (eff.kind === "startAutomation") return executeStart(eff, env);
  const owner = env.automation.ownerId;
  if (!owner) return noOwner();
  const key = effectKey(env.runId, eff.path);
  try {
    return await actionInTx(eff, env, owner, key);
  } catch (error) {
    // Un rifiuto a metà (un legame, un valore): la transazione è annullata, task compresa (D6).
    if (error instanceof Refused) return error.outcome;
    throw error;
  }
}

/** Gli effetti che scrivono nel progetto, in UNA transazione con la loro chiave. */
async function actionInTx(eff: ActionEffect, env: EffectEnv, owner: string, key: string): Promise<EffectOutcome> {
  return env.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('stubwise.automation_run_id', ${env.runId}, true)`);
    // Fatto già (un passo rifatto): la stessa risposta della prima volta.
    const [prev] = await tx.select().from(automationEffects).where(eq(automationEffects.idempotencyKey, key));
    if (prev) {
      // Un passo rifatto ridà gli stessi dati in uscita (D2), letti dalla task creata.
      const replay: EffectOutcome = { input: { kind: "effect_result" as const, ok: true, codes: await codesOf(tx, prev.kind, prev.objectId) } };
      return prev.kind === "task" && prev.objectId ? withFields(replay, await taskOutputs(tx, prev.objectId)) : replay;
    }
    const projectIds = [env.automation.projectId, eff.projectTarget?.mode === "fixed" ? eff.projectTarget.projectId : null].filter((p): p is string => !!p);
    const world = await loadPlanWorld(tx, { ownerId: owner, projectIds, ...namedIn(eff) });
    const automation = env.automation as Automation;
    const record = async (kind: "task" | "milestone" | "request" | "notification", objectId: string | null) =>
      tx.insert(automationEffects).values({ runId: env.runId, path: eff.path, round: ROUND, idempotencyKey: key, kind, objectId });

    switch (eff.kind) {
      case "createTask": {
        // Sviluppo prodotti, fetta 4.1 (D6): i riferimenti del «crea task» ricco, come li vede il proprietario.
        const rich = eff.args as { taskTypeId?: string | null; parentId?: string | null; blockedByIds?: string[]; milestoneId?: string | null; clientId?: string | null };
        const taskProject = projectIds.at(-1) ?? env.automation.projectId ?? "";
        const refs = await loadTaskRefs(tx, {
          ownerId: owner,
          projectId: taskProject,
          taskTypeId: rich.taskTypeId ?? null,
          taskIds: [...(rich.parentId ? [rich.parentId] : []), ...(rich.blockedByIds ?? [])],
          milestoneId: rich.milestoneId ?? null,
          clientId: rich.clientId ?? null,
        });
        const p = planTask({ ...world, ...refs }, eff, automation, owner, env.now);
        if (!p.ok) return p.outcome;
        const { plan } = p;
        // Un traguardo da un dato (D2), o creato da un passo precedente, solo se è di questo progetto.
        const milestoneRef = plan.milestoneId ?? plan.milestoneCode;
        const [milestone] = milestoneRef
          ? await tx.select({ id: milestones.id }).from(milestones).where(and(eq(milestones.id, milestoneRef), eq(milestones.projectId, plan.projectId)))
          : [];
        const ticket = await createTicket(tx, {
          projectId: plan.projectId,
          title: plan.title,
          body: plan.description,
          type: "task",
          priority: "medium",
          source: "automation",
          requestedByUserId: owner,
          // Il proprietario, per conto del quale gira: `source: "automation"`
          // non dà `task.assigned` (l'assegnatario riceve già
          // `task.created_by_automation`, obbligatorio).
          actorId: owner,
          automationRunId: env.runId,
          ...(plan.assignee.assigneeId ? { assigneeId: plan.assignee.assigneeId } : {}),
          ...(plan.departmentId ? { departmentId: plan.departmentId } : {}),
          ...(plan.dueDate ? { dueDate: plan.dueDate } : {}),
          ...(plan.startDate ? { startDate: plan.startDate } : {}),
          ...(milestone ? { milestoneId: milestone.id } : {}),
          ...(plan.taskTypeId ? { taskTypeId: plan.taskTypeId } : {}),
          ...(plan.clientId ? { clientId: plan.clientId } : {}),
        });
        // D6: legami e valori nella STESSA transazione; un rifiuto annulla anche la task.
        const end = { id: ticket.id, number: ticket.number, projectId: plan.projectId };
        const links = [
          ...(plan.parentId ? [{ from: plan.parentId, kind: "parent" as const }] : []),
          ...plan.blockedByIds.map((id) => ({ from: id, kind: "blocks" as const })),
        ];
        for (const l of links) {
          const [other] = await tx.select({ id: tickets.id, number: tickets.number, projectId: tickets.projectId }).from(tickets).where(eq(tickets.id, l.from));
          if (!other) throw new Refused(failed("task_not_found", { code: "taskNotFound" }, "Una task indicata dal passo (padre o bloccante) non c'è più."));
          const r = await insertTicketLink(tx, { source: other, target: end, kind: l.kind, actorId: owner });
          if (!r.ok) throw new Refused(linkRefusal(r.error));
        }
        if (plan.fields.length > 0) {
          try {
            await writeFieldValuesTx(tx, owner, { kind: "task", id: ticket.id }, plan.fields.map((f) => ({ key: f.key, value: f.value as CustomFieldValue })));
          } catch (error) {
            if (error instanceof CustomFieldValueError) {
              throw new Refused(failed("invalid_input", { code: "badFieldValue", params: { key: error.key } }, `Il valore per «${error.key}» non va bene per il campo (${error.code}).`));
            }
            throw error;
          }
        }
        await record("task", ticket.id);
        return withFields(done([`${await projectCode(tx, plan.projectId)}-${ticket.number}`], plan.projectId, plan.assignee.reason), await taskOutputs(tx, ticket.id));
      }
      case "createMilestone": {
        const p = planMilestone(world, eff, automation, owner, env.now);
        if (!p.ok) return p.outcome;
        // Il nome è unico per progetto: «esiste già» è un dato non valido, non un guasto.
        if (await milestoneNameTaken(tx, p.plan.projectId, p.plan.name)) {
          return failed("invalid_input", { code: "milestoneExists", params: { name: p.plan.name } }, `Un traguardo «${p.plan.name}» esiste già nel progetto.`);
        }
        const created = await createMilestone(tx, { projectId: p.plan.projectId, name: p.plan.name, dueDate: p.plan.dueDate, automationRunId: env.runId });
        if (!created.ok) {
          return failed("invalid_input", { code: "invalidInput", params: { message: created.error } }, `Dati non validi per il passo (${created.error}).`);
        }
        await record("milestone", created.milestone.id);
        return done([created.milestone.id], p.plan.projectId);
      }
      case "createRequest": {
        const p = planRequest(world, eff, automation, owner);
        if (!p.ok) return p.outcome;
        const itemId = await createRequestItem(tx, { projectId: p.plan.projectId, title: p.plan.title, document: p.plan.description, requesterId: owner, automationRunId: env.runId, estimate: false });
        await record("request", itemId);
        return done(await codesOf(tx, "request", itemId), p.plan.projectId);
      }
      case "notify": {
        const p = planNotify(world, eff, automation, owner);
        if (!p.ok) return p.outcome;
        const ids: string[] = [];
        // Uno per persona: ognuno legge e archivia il suo.
        for (const personId of p.plan.personIds) {
          const out = await publishNotification(
            tx,
            {
              kind: "automation.notify",
              projectId: p.plan.projectId ?? env.automation.projectId ?? null,
              automationId: env.automation.id,
              automationCode: env.automation.code,
              automationName: env.automation.name,
              runId: env.runId,
              runNumber: env.runNumber,
              message: p.plan.text,
            },
            { ...(p.plan.projectId ? { projectId: p.plan.projectId } : {}), accountUserId: personId },
          );
          ids.push(...out.notificationIds);
        }
        await record("notification", ids[0] ?? null);
        return done(ids, p.plan.projectId ?? undefined);
      }
      default:
        return notAvailable();
    }
  });
}

/** Il codice di ciò che un effetto ha creato, come lo scrive il registro. */
/** Le esecuzioni della catena di `runId`: lei e le sue antenate (`parent_run_id`). */
async function chainOf(tx: Tx, runId: string): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(sql`
    with recursive chain(id, parent_run_id, depth) as (
      select id, parent_run_id, 0 from ${automationRuns} where id = ${runId}
      union all
      select r.id, r.parent_run_id, c.depth + 1 from ${automationRuns} r join chain c on r.id = c.parent_run_id where c.depth < 16
    )
    select id from chain
  `);
  return [...rows].map((r) => r.id);
}

/**
 * L'esito di un'email già scritta (la chiave c'è): partita → ok col messaggio;
 * fallita → il codice del mittente, che NESSUNO ritenta da solo; in coda o in
 * invio → ancora in volo.
 */
async function emailResult(tx: Tx, objectId: string | null): Promise<EffectOutcome | EffectPending> {
  const [row] = objectId ? await tx.select().from(mailOutgoing).where(eq(mailOutgoing.id, objectId)) : [];
  if (!row) return failed("email_gone", { code: "emailGone" }, "L'invio dell'email non si trova più.");
  if (row.state === "sent") return done(row.gmailMessageId ? [row.gmailMessageId] : []);
  if (row.state === "failed") {
    const code = row.error ?? "other";
    return failed(code, { code: "emailFailed", params: { error: code } }, `L'email non è partita (${code}). Si rimanda solo con «Riprova».`);
  }
  if (row.state === "cancelled") return failed("cancelled", { code: "emailCancelled" }, "L'invio dell'email è stato annullato.");
  return { pending: true };
}

/**
 * «Manda email» (area 7, F2, S3; C-F2-1): il piano condiviso (`planEmail`: il
 * tetto sulla catena, la casella, l'indirizzo), poi NELLA STESSA transazione
 * l'invio trattenuto della Posta — senza bozza, dalla casella scelta, `send_at`
 * adesso (C-F2-2), nella conversazione della prima email allo stesso
 * indirizzo — e l'effetto con la sua chiave. Il mittente della Posta lo manda;
 * il passo aspetta l'esito (`emailResult`).
 */
async function executeEmail(eff: ActionEffect, env: EffectEnv): Promise<EffectOutcome | EffectPending> {
  const owner = env.automation.ownerId;
  if (!owner) return noOwner();
  const key = effectKey(env.runId, eff.path);
  return env.db.transaction(async (tx) => {
    const [prev] = await tx.select().from(automationEffects).where(eq(automationEffects.idempotencyKey, key));
    if (prev) return emailResult(tx, prev.objectId);
    const chain = await chainOf(tx, env.runId);
    const [sentRow] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(mailOutgoing)
      .where(and(inArray(mailOutgoing.automationRunId, chain), ne(mailOutgoing.state, "cancelled")));
    const chosen = env.mailbox?.accountId ?? null;
    const box = await automationMailboxOf(tx, owner, chosen);
    const world = {
      ...(await loadPlanWorld(tx, { ownerId: owner, projectIds: env.automation.projectId ? [env.automation.projectId] : [], personIds: [], departmentIds: [] })),
      ownerMailbox: () => (box.ok ? { ok: true as const, address: box.address } : { ok: false as const, reason: box.reason === "no_read_scope" ? ("no_scope" as const) : box.reason }),
    };
    const p = planEmail(world, eff, owner, sentRow?.n ?? 0, env.mailbox?.address ?? null);
    if (!p.ok) return p.outcome;
    if (!box.ok) return failed("mailbox_missing", { code: "noMailbox" }, "Nessuna casella: l'email non è partita.");
    // La stessa conversazione: la prima email di QUESTA esecuzione allo stesso indirizzo.
    const earlier = await tx
      .select({ to: mailOutgoing.toAddresses, threadId: mailOutgoing.gmailThreadId })
      .from(mailOutgoing)
      .where(and(eq(mailOutgoing.automationRunId, env.runId), eq(mailOutgoing.accountId, box.accountId), eq(mailOutgoing.state, "sent")))
      .orderBy(mailOutgoing.createdAt);
    const thread = sameConversation(
      earlier.map((e) => ({ to: e.to[0]?.email ?? "", threadId: e.threadId })),
      p.plan.to,
    );
    const domain = box.address.split("@")[1] ?? "stubwise";
    const [row] = await tx
      .insert(mailOutgoing)
      .values({
        userId: owner,
        accountId: box.accountId,
        automationRunId: env.runId,
        sendAt: sql`now()`,
        toAddresses: [{ email: p.plan.to, name: null }],
        subject: p.plan.subject,
        body: p.plan.body,
        gmailThreadId: thread?.threadId ?? null,
        rfcMessageId: `<automation-${randomUUID()}@${domain}>`,
      })
      .returning({ id: mailOutgoing.id });
    await tx.insert(automationEffects).values({ runId: env.runId, path: eff.path, round: ROUND, idempotencyKey: key, kind: "email", objectId: row!.id });
    await tx.execute(sql`select pg_notify(${MAIL_OUTGOING_CHANNEL}, ${JSON.stringify({ outgoingId: row!.id })})`);
    return { pending: true as const };
  });
}

/**
 * «Riprova» di un'email fallita (il gesto, mai il motore da solo): toglie la
 * chiave dell'invio fallito o annullato, così il passo rifatto ne scrive uno
 * nuovo. Un'email in coda, in invio o partita non si tocca.
 */
export async function releaseFailedEmail(db: Db, runId: string, path: string): Promise<"released" | "already_sent" | "none"> {
  const key = effectKey(runId, path);
  return db.transaction(async (tx) => {
    const [prev] = await tx.select().from(automationEffects).where(and(eq(automationEffects.idempotencyKey, key), eq(automationEffects.kind, "email")));
    if (!prev?.objectId) return "none" as const;
    const [row] = await tx.select({ state: mailOutgoing.state, error: mailOutgoing.error }).from(mailOutgoing).where(eq(mailOutgoing.id, prev.objectId));
    // Review F2, I1: Gmail l'ha GIÀ mandata (la scrittura di `sent` è fallita): la
    // chiave resta, o «Riprova» manderebbe un doppione. Si guarda Gmail e si salta.
    if (row?.state === "failed" && row.error === "sent_unrecorded") return "already_sent" as const;
    if (row && row.state !== "failed" && row.state !== "cancelled") return "none" as const;
    await tx.delete(automationEffects).where(eq(automationEffects.id, prev.id));
    return "released" as const;
  });
}

async function codesOf(tx: Tx, kind: string, objectId: string | null): Promise<string[]> {
  if (!objectId) return [];
  if (kind === "request") {
    const [r] = await tx
      .select({ number: backlogItems.number, code: projects.code })
      .from(backlogItems)
      .innerJoin(projects, eq(projects.id, backlogItems.projectId))
      .where(eq(backlogItems.id, objectId));
    return r ? [`${r.code}-R${r.number}`] : [];
  }
  if (kind === "task") {
    const rows = await tx.execute<{ code: string }>(sql`select p.code || '-' || t.number as code from tickets t join projects p on p.id = t.project_id where t.id = ${objectId}`);
    return [...rows].map((r) => r.code);
  }
  if (kind === "run") {
    const rows = await tx.execute<{ code: string }>(sql`select a.code || ' #' || r.n as code from automation_runs r join automations a on a.id = r.automation_id where r.id = ${objectId}`);
    return [...rows].map((r) => r.code);
  }
  return [objectId];
}
