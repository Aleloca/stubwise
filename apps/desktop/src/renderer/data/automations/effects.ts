import type { CustomFieldValue, EffectRequest, FindPlan, FoundTask } from "@stubwise/shared";
import {
  askDecisionAs,
  automationLinksRefusal,
  commitAutomationLinks,
  createMilestoneAs,
  createRequestAs,
  createTaskAs,
  recordDecisionAs,
  updateTaskAs,
} from "../api-mutations";
import { planNewTaskValues } from "../projectSettings/customFieldValues";
import { lower } from "../mail/compose";
import { canSeeMessage } from "../mail/visibility";
import { sendNow } from "../mail/send";
import { runHref } from "../routes";
import { familyOf, holdAutomationSignals, newId, state, visibleProjectIds } from "../store";
import type { Automation, AutomationRun } from "../types";
import { fakeClaude } from "./claudeFake";
import { driveFolderStep } from "./driveFolder";
import {
  asFailure,
  bouncedFailure,
  failed,
  findOutcome,
  planAskDecision,
  planFindTask,
  planRecordDecision,
  planUpdateTask,
  planEmail,
  planMilestone,
  planNotify,
  planRequest,
  planStart,
  planTask,
  resolveProject,
  runLimitFailure,
  type ActionEffect,
  type EffectOutcome,
  type ThreadOf,
} from "./plans";
import { runCode } from "./visibility";

// L'UNICO esecutore degli effetti delle automazioni (area 7). Il motore
// chiede (`EffectRequest`), questo modulo fa — con le scritture di oggi, a
// nome del PROPRIETARIO dell'automazione e coi suoi permessi — e risponde
// con l'input che rientra nel motore. Nessun altro punto del prototipo crea
// task, traguardi, richieste, email o notifiche per un'automazione.
//
// - Permesso perso (il proprietario non vede più il progetto, o non ha il
//   permesso di creare) → `permission_lost`, mai un'azione a nome di altri.
// - Le email partono SOLO da una casella del proprietario (`sendNow` della
//   Posta, area 6): senza casella `mailbox_missing`, account scaduto
//   `mailbox_expired`. Il limite di 20 email vale per la catena intera
//   degli avvii (`startAutomation`).
// - Il progetto «del cliente» si trova nella tabella cliente → progetto;
//   uno che il proprietario non vede vale come non trovato (R-G5): l'attesa
//   «scegli il progetto».
// - Ogni task e traguardo creato porta `automationRef`.
// - Ogni azione è un PIANO (`plans.ts`: controlli e risoluzioni, senza
//   scrivere) seguito dalla scrittura. La prova (`simulate.ts`) usa gli
//   stessi piani e non scrive mai.
// Gli errori sono codici macchina; la prosa sta solo nel `reason` della riga.

export { CHAIN_MAX, type EffectOutcome } from "./plans";

export interface EffectEnv {
  run: AutomationRun;
  automation: Automation;
  /** L'«adesso» dell'esecuzione (ISO). */
  now: string;
  /** Avvia l'esecuzione figlia di `startAutomation` (la crea il runner). */
  spawn(target: Automation, event: Record<string, unknown>): AutomationRun | null;
}

/** L'esecuzione che sta eseguendo un effetto adesso: i segnali che produce sono suoi (catene). */
let origin: string | null = null;
export const currentOrigin = (): string | null => origin;

const done = (codes: string[], projectId?: string, reason?: string): EffectOutcome => ({
  input: { kind: "effect_result", ok: true, codes, ...(reason ? { reason } : {}) },
  ...(projectId ? { projectId } : {}),
});

/** Le esecuzioni della stessa catena di avvii (dalla radice). */
export function chainOf(run: AutomationRun): AutomationRun[] {
  let root = run;
  while (root.parentRunId) {
    const parent = state.automationRuns.find((r) => r.id === root.parentRunId);
    if (!parent) break;
    root = parent;
  }
  const out: AutomationRun[] = [];
  const visit = (r: AutomationRun) => {
    out.push(r);
    for (const child of state.automationRuns.filter((c) => c.parentRunId === r.id)) visit(child);
  };
  visit(root);
  return out;
}

/** Le automazioni sopra un'esecuzione nella catena, la sua compresa. */
export function ancestorsOf(run: AutomationRun): AutomationRun[] {
  const out = [run];
  let cur = run;
  while (cur.parentRunId) {
    const parent = state.automationRuns.find((r) => r.id === cur.parentRunId);
    if (!parent) break;
    out.push(parent);
    cur = parent;
  }
  return out;
}

const emailsSent = (runs: AutomationRun[]) =>
  runs.reduce(
    (n, r) => n + r.log.filter((e) => e.kind === "sendEmail" && e.outcome === "ok").length,
    0,
  );

// --- le azioni ----------------------------------------------------------------------

function createTask(eff: ActionEffect, env: EffectEnv, owner: string) {
  const { automation: a, run } = env;
  const p = planTask(eff, a, owner, env.now);
  if (!p.ok) return p.outcome;
  const { plan } = p;
  // Un traguardo da un dato (Sviluppo prodotti, fetta 4.1, D2), o creato da un passo precedente; solo di questo progetto.
  const milestoneRef = plan.milestoneId ?? plan.milestoneCode;
  const milestone = state.milestones.find((m) => m.id === milestoneRef && m.projectId === plan.projectId);
  // D6: valori e legami si controllano PRIMA di creare (il server lo fa in UNA transazione): un rifiuto non lascia niente.
  const values = planNewTaskValues(
    { projectId: plan.projectId, type: "activity", taskTypeId: plan.taskTypeId },
    plan.fields.map((f) => ({ key: f.key, value: f.value as CustomFieldValue })),
  );
  if (!values.ok) {
    // Review D7: il registro nomina la chiave che ha fallito.
    const key = values.key ?? "";
    return failed("invalid_input", { code: "badFieldValue", params: { key } }, `Il valore per «${key}» non va bene per il campo (${values.error}).`);
  }
  const links = [
    ...(plan.parentId ? [{ from: plan.parentId, kind: "parent" as const }] : []),
    ...plan.blockedByIds.map((id) => ({ from: id, kind: "blocks" as const })),
  ];
  const linkRefusal = automationLinksRefusal(plan.projectId, links);
  if (linkRefusal === "task_other_project")
    return failed("task_other_project", { code: "taskOtherProject" }, "Una task indicata dal passo è di un altro progetto.");
  if (linkRefusal) return failed("task_not_found", { code: "taskNotFound" }, "Una task indicata dal passo (padre o bloccante) non c'è.");
  // I segnali delle automazioni partono dopo i legami e i valori: l'evento della task li vede (come il consumatore).
  const held = holdAutomationSignals();
  try {
    // Origine e riferimento entrano alla creazione: decidono l'avviso
    // («task.created_by_automation», non «task.created»).
    const task = createTaskAs(
      owner,
      {
        projectId: plan.projectId,
        title: plan.title,
        description: plan.description,
        assigneeId: plan.assignee.assigneeId,
        departmentId: plan.departmentId ?? undefined,
        dueDate: plan.dueDate,
        milestoneId: milestone?.id ?? null,
        ...(plan.taskTypeId ? { taskTypeId: plan.taskTypeId } : {}),
        ...(plan.clientId ? { clientId: plan.clientId } : {}),
        ...(plan.startDate ? { startDate: plan.startDate } : {}),
      },
      { source: "automation", automationRef: { automationId: a.id, runId: run.id } },
    );
    commitAutomationLinks(owner, task, links);
    values.commit(owner, task);
    held.release();
    return withFields(done([task.code], plan.projectId, plan.assignee.reason), taskOutputs(task.id));
  } catch (error) {
    held.discard();
    return asFailure(error, owner);
  }
}

/** Aggiunge all'esito i dati in uscita del passo (Sviluppo prodotti, fetta 4.1, D2). */
function withFields(outcome: EffectOutcome, fields: Record<string, unknown>): EffectOutcome {
  return outcome.input.kind === "effect_result" ? { ...outcome, input: { ...outcome.input, fields } } : outcome;
}

/** I dati di una task creata, come li scrive un «crea task» con un nome (`TASK_OUTPUT_FIELDS`). */
function taskOutputs(taskId: string): Record<string, unknown> {
  const t = state.tasksById.get(taskId);
  if (!t) return {};
  return { id: t.id, codice: t.code, titolo: t.title, inizio: t.startDate ?? "", scadenza: t.dueDate ?? "", "traguardo.id": t.milestoneId ?? "" };
}

function createMilestone(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planMilestone(eff, env.automation, owner, env.now);
  if (!p.ok) return p.outcome;
  const milestone = createMilestoneAs(owner, p.plan.projectId, {
    name: p.plan.name,
    dueDate: p.plan.dueDate,
  });
  milestone.automationRef = { automationId: env.automation.id, runId: env.run.id };
  return done([milestone.id], p.plan.projectId);
}

function createRequest(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planRequest(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  const request = createRequestAs(owner, p.plan);
  return done([request.code], p.plan.projectId);
}

function sendEmail(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planEmail(
    eff,
    owner,
    emailsSent(chainOf(env.run)),
    (to) => threadFor(env.run, owner, to),
    (i) => `att-${env.run.id}-${eff.stepId}-${i}`,
    env.automation.mailbox ?? null,
  );
  if (!p.ok) return p.outcome;
  const message = sendNow(owner, p.plan.input, { from: env.automation.mailbox ?? null });
  if (message.delivery?.state !== "sent") return bouncedFailure(p.plan.to);
  return done([message.id]);
}

/**
 * Le email di un'esecuzione allo stesso indirizzo stanno in UNA
 * conversazione (il promemoria risponde alla richiesta): la risposta del
 * cliente vi arriva comunque risponda, e sblocca l'attesa del passo che la
 * aspetta. Una conversazione che il proprietario non vede (è cambiato) ne
 * apre una nuova.
 */
function threadFor(run: AutomationRun, owner: string, to: string): ThreadOf {
  const sent = run.log
    .filter((e) => e.kind === "sendEmail" && e.outcome === "ok")
    .flatMap((e) => e.effects.map((x) => x.code));
  const prior = sent
    .map((id) => state.mailMessages.find((m) => m.id === id))
    .filter(
      (m) =>
        m?.delivery?.state === "sent" &&
        m.from.personId === owner &&
        m.to.some((a) => lower(a.email) === lower(to)),
    )
    .at(-1);
  const last = prior
    ? state.mailMessages
        .filter((m) => m.threadId === prior.threadId && canSeeMessage(owner, m))
        .sort((a, b) => a.at.localeCompare(b.at))
        .at(-1)
    : undefined;
  return last
    ? { threadId: last.threadId, mode: "reply" as const, replyToMessageId: last.id, quote: false }
    : { threadId: null, mode: "new" as const, replyToMessageId: null };
}

function notify(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planNotify(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  const code = runCode(env.run);
  // Uno per persona (un reparto ne avvisa più d'una): ognuno legge e archivia il suo.
  const ids = p.plan.personIds.map((personId) => {
    const notification = {
      id: newId("n"),
      kind: "automation.notify",
      projectId: p.plan.projectId,
      objectCode: code,
      departmentId: null,
      recipientIds: [personId],
      title: `${env.automation.name} · ${code}`,
      body: p.plan.text,
      createdAt: env.now,
      read: false,
      archived: false,
      snoozedUntil: null,
      link: runHref(env.automation.code, env.run.n),
    };
    state.notifications.push(notification);
    return notification.id;
  });
  return done(ids);
}

function startAutomation(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planStart(
    eff,
    owner,
    ancestorsOf(env.run).map((r) => r.automationId),
  );
  if (!p.ok) return p.outcome;
  const child = env.spawn(p.plan, env.run.event);
  if (!child) return runLimitFailure(p.plan.name);
  return done([runCode(child)]);
}

// --- Sviluppo prodotti, fetta 4.2: trova, chiedi e registra una decisione, aggiorna (D9–D12) ---

/** Le task che «trova task» trova (D9): del progetto che il proprietario vede, nel traguardo e del tipo, in ordine di numero. Anche la prova. */
export function foundTasksFor(owner: string, plan: FindPlan): FoundTask[] {
  if (!visibleProjectIds(owner).has(plan.projectId)) return [];
  return state.tasks
    .filter(
      (t) =>
        t.projectId === plan.projectId &&
        (!plan.milestoneId || t.milestoneId === plan.milestoneId) &&
        (!plan.taskTypeId || t.taskTypeId === plan.taskTypeId) &&
        (!plan.openOnly || familyOf(t) !== "closed"),
    )
    // In ordine di numero: il numero è la coda del codice (`ACQ-12`).
    .sort((a, b) => Number(a.code.split("-").at(-1)) - Number(b.code.split("-").at(-1)))
    .map((t) => taskOutputs(t.id) as FoundTask);
}

/** «Trova task» (D9). */
function findTask(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planFindTask(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  return findOutcome(foundTasksFor(owner, p.plan), p.plan.projectId);
}

/** «Chiedi una decisione» (D10): la richiesta porta l'esecuzione; il motore poi la aspetta. */
function askDecision(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planAskDecision(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  const request = askDecisionAs(
    owner,
    { taskId: p.plan.taskId, askedOfId: p.plan.askedOfId, question: p.plan.question, options: p.plan.options },
    { automationId: env.automation.id, runId: env.run.id },
  );
  return withFields(done([], p.plan.projectId), { decisionId: request.id });
}

/** «Registra decisione» (D11): i testi dei modelli di chi costruisce; «ha deciso» chi ha risposto (P4). */
function recordDecision(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planRecordDecision(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  const { plan } = p;
  recordDecisionAs(
    owner,
    plan.projectId,
    { title: plan.title, decision: plan.decision, ...(plan.context ? { context: plan.context } : {}), ...(plan.taskId ? { taskId: plan.taskId } : {}) },
    "automation",
    { decidedById: plan.decidedById, consequences: plan.consequences, automationRef: { automationId: env.automation.id, runId: env.run.id } },
  );
  return done([], plan.projectId);
}

/** «Aggiorna task» (D12): lo scrittore delle task, col blocco; i valori controllati PRIMA (niente a metà). */
function updateTask(eff: ActionEffect, env: EffectEnv, owner: string) {
  const p = planUpdateTask(eff, env.automation, owner);
  if (!p.ok) return p.outcome;
  const { plan } = p;
  const task = state.tasksById.get(plan.taskId)!;
  const values = planNewTaskValues(
    { projectId: task.projectId, type: task.type, taskTypeId: task.taskTypeId ?? null },
    plan.fields.map((f) => ({ key: f.key, value: f.value as CustomFieldValue })),
    task,
  );
  if (!values.ok) {
    const key = values.key ?? "";
    return failed("invalid_input", { code: "badFieldValue", params: { key } }, `Il valore per «${key}» non va bene per il campo (${values.error}).`);
  }
  // Review 13: come «crea task», i segnali delle automazioni partono dopo i valori
  // (il server scrive task e valori in una transazione, e l'evento li vede insieme).
  const held = holdAutomationSignals();
  try {
    updateTaskAs(owner, plan.taskId, {
      ...(plan.statusId ? { statusId: plan.statusId } : {}),
      ...(plan.assigneeId ? { assigneeId: plan.assigneeId } : {}),
      ...(plan.startDate ? { startDate: plan.startDate } : {}),
      ...(plan.dueDate ? { dueDate: plan.dueDate } : {}),
    });
  } catch (error) {
    held.discard();
    const e = error as { code?: string; blockerId?: string };
    if (e.code === "blocked_by_open") {
      // Il bloccante si nomina solo se il proprietario lo vede (D8 della fetta 2).
      const blocker = e.blockerId ? state.tasksById.get(e.blockerId) : undefined;
      return blocker && visibleProjectIds(owner).has(blocker.projectId)
        ? failed("blocked_by_open", { code: "blockedByOpen", params: { task: blocker.code } }, `La task è bloccata da ${blocker.code}, ancora aperta.`)
        : failed("blocked_by_open", { code: "blockedByHidden" }, "La task è bloccata da una task ancora aperta.");
    }
    if (e.code === "start_after_due") return failed("start_after_due", { code: "startAfterDue" }, "L'inizio viene dopo la scadenza.");
    throw error;
  }
  values.commit(owner, task);
  held.release();
  return done([task.code], plan.projectId, plan.reason);
}

/**
 * «Crea cartella Google» (sviluppo prodotti, fetta 5, S5): col service account
 * dell'istanza (`driveFolder.ts`); scrive `cartella.url` e `cartella.nome`.
 */
function createDriveFolder(eff: ActionEffect, env: EffectEnv, owner: string) {
  const projectId = env.automation.projectId;
  const milestoneId = (eff.args as { milestoneId?: string }).milestoneId ?? "";
  const r = driveFolderStep(owner, projectId, milestoneId, true);
  if (!r.ok) return r.outcome;
  return withFields(
    done([], projectId ?? undefined, r.existing ? "Il traguardo aveva già la cartella: si usa quella." : undefined),
    { url: r.outputs.url, nome: r.outputs.nome },
  );
}

// --- l'esecutore ------------------------------------------------------------------

/** Esegue un effetto a nome del proprietario e restituisce l'input da rimettere nel motore. */
export function executeEffect(eff: EffectRequest, env: EffectEnv): EffectOutcome {
  const owner = env.automation.ownerId;
  if (eff.kind === "claude") {
    return { input: fakeClaude(eff.step, eff.vars, owner) };
  }
  if (!owner) {
    return failed(
      "permission_lost",
      { code: "noOwner" },
      "Permesso perso: l'automazione non ha un proprietario.",
    );
  }
  if (eff.kind === "resolve_project") return resolveProject(eff, owner);
  origin = env.run.id;
  try {
    switch (eff.kind) {
      case "createTask":
        return createTask(eff, env, owner);
      case "createMilestone":
        return createMilestone(eff, env, owner);
      case "createRequest":
        return createRequest(eff, env, owner);
      case "sendEmail":
        return sendEmail(eff, env, owner);
      case "notify":
        return notify(eff, env, owner);
      case "startAutomation":
        return startAutomation(eff, env, owner);
      case "findTask":
        return findTask(eff, env, owner);
      case "askDecision":
        return askDecision(eff, env, owner);
      case "recordDecision":
        return recordDecision(eff, env, owner);
      case "updateTask":
        return updateTask(eff, env, owner);
      case "createDriveFolder":
        return createDriveFolder(eff, env, owner);
    }
  } catch (error) {
    return asFailure(error, owner);
  } finally {
    origin = null;
  }
}
