import { CHAIN_MAX } from "@stubwise/shared";
import { clientKeyOf, PROJECT_NOT_FOUND, type EffectRequest } from "@stubwise/shared";
import { planEmail as sharedPlanEmail, type EmailWorld, type OwnerMailbox } from "@stubwise/shared";
import { show } from "@stubwise/shared";
import * as core from "../../domain/automations/planCore";
import type { PlanWorld } from "../../domain/automations/planCore";
import {
  checkAskDecision,
  checkRecordDecision,
  checkEditTasks,
  checkNewMilestone,
  checkNewRequest,
  checkNewTask,
  defaultDepartmentOf,
} from "../api-mutations";
import type { MailDraftInput } from "../mail/compose";
import { checkSendNow } from "../mail/send";
import { PEOPLE } from "../seed/people";
import { canI } from "../admin/common";
import { isLiveTaskTypeOf } from "../projectSettings/taskTypeRefs";
import { isFullAdmin, state, visibleProjectIds } from "../store";
import type { Automation } from "../types";
import {
  canManageAutomation,
  canSeeAutomation,
  departmentRecipients,
  holdersOfRole,
  isDeactivated,
} from "./visibility";

// I PIANI delle azioni delle automazioni (area 7): cosa farebbe un'azione,
// con i controlli e le risoluzioni dell'esecuzione vera, senza scrivere
// niente. L'esecutore vero (`effects.ts`) fa il piano e poi scrive; la prova
// (`simulate.ts`) usa solo il piano. Così la prova fallisce dove fallirebbe
// la vera, con lo stesso codice e la stessa motivazione.
//
// Dalla R3 della fetta 1 i piani della fetta 1 (task, traguardo, richiesta,
// avviso, il progetto del passo) stanno in `domain/automations/planCore.ts`,
// puri e col mondo da fuori: qui il mondo è lo store del prototipo, e le
// firme restano quelle di prima. Email (F2), «avvia un'altra» e il progetto
// del cliente (F4) restano qui.

/** Il mondo dei piani nel prototipo: lo store. */
export const storeWorld: PlanWorld = {
  // Ogni lettura al momento (non un riferimento preso al caricamento): questi
  // moduli si importano a vicenda, e un `const` letto troppo presto è vuoto.
  person: (id) => PEOPLE.find((p) => p.id === id),
  isDeactivated: (id) => isDeactivated(id),
  holdersOfRole: (projectId, role) => holdersOfRole(projectId, role),
  departmentRecipients: (departmentId, projectId) => departmentRecipients(departmentId, projectId),
  canSeeProject: (personId, projectId) => visibleProjectIds(personId).has(projectId),
  projectGone: (projectId) => {
    const project = state.projectsById.get(projectId);
    return !project || !!project.archived;
  },
  checkNewTask: (owner, input) => checkNewTask(owner, input),
  checkNewMilestone: (owner, projectId, input) => checkNewMilestone(owner, projectId, input),
  checkNewRequest: (owner, input) => checkNewRequest(owner, input),
  defaultDepartmentOf: (personId) => defaultDepartmentOf(personId),
  // Il nome di un traguardo è unico per progetto (come l'esecutore: confronto esatto).
  milestoneNameTaken: (projectId, name) =>
    state.milestones.some((m) => m.projectId === projectId && m.name === name),
  // Sviluppo prodotti, fetta 4.1 (D6): i riferimenti del «crea task» ricco (`loadTaskRefs` del server).
  taskTypeLive: (projectId, taskTypeId) => isLiveTaskTypeOf(projectId, taskTypeId),
  taskVisible: (owner, projectId, taskId) => {
    const t = state.tasksById.get(taskId);
    return !!t && t.projectId === projectId && visibleProjectIds(owner).has(projectId);
  },
  milestoneInProject: (projectId, milestoneId) =>
    state.milestones.some((m) => m.id === milestoneId && m.projectId === projectId),
  companyLive: (projectId, companyId) =>
    state.projectClients.some((c) => c.id === companyId && c.projectId === projectId && !c.archivedAt),
  // Review B1 e B8, come `loadPlanWorld`/`loadTaskRefs` del server.
  checkEditTasks: (owner, projectId) => checkEditTasks(owner, projectId),
  // Fetta 4b: Claude incaricato (`claudeAssignment`), come `loadPlanWorld` del server.
  taskTypeIsAnalysis: (projectId, taskTypeId) =>
    state.projectTaskTypes.some((t) => t.id === taskTypeId && t.projectId === projectId && !t.archivedAt && t.claudeWork === "analysis"),
  claudeId: () => PEOPLE.find((p) => p.isClaude)?.id ?? null,
  checkStartRuns: (owner, projectId) => {
    if (!visibleProjectIds(owner).has(projectId)) throw new Error("not_found");
    if (!canI(owner, "runs.start", projectId)) throw new Error("forbidden");
  },
  taskInOtherProject: (projectId, taskId) => {
    const t = state.tasksById.get(taskId);
    return !!t && t.projectId !== projectId;
  },
  // Sviluppo prodotti, fetta 4.2: la task di un passo, chi decide, i permessi delle rotte (`loadTaskSubject` del server).
  taskOf: (owner, taskId) => {
    const t = state.tasksById.get(taskId);
    return t && visibleProjectIds(owner).has(t.projectId) ? { projectId: t.projectId, taskTypeId: t.taskTypeId ?? null } : null;
  },
  canDecideOn: (personId, taskId) => {
    const t = state.tasksById.get(taskId);
    // Review 14: il full admin è membro implicito di ogni progetto, come nel worker (`canDecideOn`).
    const member = state.projectsById.get(t?.projectId ?? "")?.memberIds.includes(personId) === true || isFullAdmin(personId);
    return !!t && member && visibleProjectIds(personId).has(t.projectId);
  },
  checkAskDecision: (owner, projectId) => checkAskDecision(owner, projectId),
  checkRecordDecision: (owner, projectId) => checkRecordDecision(owner, projectId),
  statusInProject: (projectId, statusId) => state.statusById.get(statusId)?.projectId === projectId,
  taskFieldType: (projectId, taskTypeId, key) => {
    const groups = new Set(
      state.customFieldGroups
        .filter((g) => g.projectId === projectId && g.appliesTo === "task_type" && g.taskTypeId === taskTypeId && g.archivedAt === null)
        .map((g) => g.id),
    );
    return state.customFields.find((f) => groups.has(f.groupId) && f.archivedAt === null && f.key === key)?.type ?? null;
  },
};

export type {
  ActionEffect,
  AssigneePlan,
  EffectOutcome,
  MilestonePlan,
  NotifyPlan,
  Planned,
  RequestPlan,
  TaskPlan,
} from "../../domain/automations/planCore";
export { failed, runLimitFailure } from "../../domain/automations/planCore";
import {
  failed,
  refuse,
  type ActionEffect,
  type EffectOutcome,
  type Planned,
} from "../../domain/automations/planCore";

export const personName = (id: string | null) => core.personName(storeWorld, id);
export const asFailure = (error: unknown, owner: string) =>
  core.asFailure(storeWorld, error, owner);
export const resolveAssignee = (
  who: Parameters<typeof core.resolveAssignee>[1],
  projectId: string,
) => core.resolveAssignee(storeWorld, who, projectId);
export const planTask = (eff: ActionEffect, a: Automation, owner: string, now: string) =>
  core.planTask(storeWorld, eff, a, owner, now);
export const planMilestone = (eff: ActionEffect, a: Automation, owner: string, now: string) =>
  core.planMilestone(storeWorld, eff, a, owner, now);
export const planRequest = (eff: ActionEffect, a: Automation, owner: string) =>
  core.planRequest(storeWorld, eff, a, owner);
export const planNotify = (eff: ActionEffect, a: Automation, owner: string) =>
  core.planNotify(storeWorld, eff, a, owner);
// Sviluppo prodotti, fetta 4.2: i piani condivisi coi permessi e le task dello store.
export const planFindTask = (eff: ActionEffect, a: Automation, owner: string) => core.planFindTask(storeWorld, eff, a, owner);
export const planAskDecision = (eff: ActionEffect, a: Automation, owner: string) => core.planAskDecision(storeWorld, eff, a, owner);
export const planRecordDecision = (eff: ActionEffect, a: Automation, owner: string) => core.planRecordDecision(storeWorld, eff, a, owner);
export const planUpdateTask = (eff: ActionEffect, a: Automation, owner: string) => core.planUpdateTask(storeWorld, eff, a, owner);
export const findOutcome = core.findOutcome;

/** La profondità massima di una catena di avvii: del motore condiviso (area 7, F1). */
export { CHAIN_MAX };

/** La casella del proprietario nello store: la scelta, o la sua; collegata e non scaduta. */
function ownerMailbox(owner: string, chosen: string | null): OwnerMailbox {
  if (
    chosen !== null &&
    !state.mailboxes.some(
      (b) => b.personId === owner && b.email.toLowerCase() === chosen.toLowerCase(),
    )
  )
    return { ok: false, reason: "chosen_gone" };
  const own = state.mailboxes.find((b) => b.personId === owner);
  if (!own) return { ok: false, reason: "none" };
  if (state.googleAccounts.find((g) => g.personId === owner)?.status !== "connected")
    return { ok: false, reason: "expired" };
  return { ok: true, address: chosen ?? own.email };
}

const emailWorld: EmailWorld = { ...storeWorld, ownerMailbox };

export interface EmailPlan {
  /** L'indirizzo della casella del proprietario da cui partirebbe. */
  from: string;
  to: string;
  subject: string;
  body: string;
  /** Ciò che si passa a `sendNow`. */
  input: MailDraftInput;
  /** L'indirizzo che non esiste: l'email partirebbe e tornerebbe indietro. */
  bounced: string | null;
}

/** La conversazione in cui va un'email: una nuova, o la risposta a un messaggio. */
export type ThreadOf = Pick<MailDraftInput, "threadId" | "mode" | "replyToMessageId" | "quote">;

/**
 * `sentSoFar`: le email già partite dalla catena (il limite di 20 la
 * conta tutta); `thread`: in quale conversazione va; `attachmentId`: l'id
 * di ogni allegato; `mailbox`: la casella scelta accendendo o pubblicando
 * (`Automation.mailbox`), che deve essere ancora una casella del
 * proprietario — altrimenti `mailbox_missing`, con l'indirizzo nella
 * motivazione. `null`: la casella del proprietario.
 */
export function planEmail(
  eff: ActionEffect,
  owner: string,
  sentSoFar: number,
  thread: (to: string) => ThreadOf,
  attachmentId: (i: number) => string,
  mailbox: string | null = null,
): Planned<EmailPlan> {
  // I controlli (tetto, casella, indirizzo) sono del motore condiviso (F2, R2).
  const checked = sharedPlanEmail(emailWorld, eff, owner, sentSoFar, mailbox);
  if (!checked.ok) return checked;
  const args = eff.args as { to: string; subject: string; body: string; attachments: unknown[] };
  const to = checked.plan.to;
  const input: MailDraftInput = {
    ...thread(to),
    to: [{ name: "", email: to, personId: null }],
    cc: [],
    subject: args.subject,
    body: args.body,
    attachments: args.attachments.map((f, i) => ({
      id: attachmentId(i),
      name: show(f) || `Allegato ${i + 1}`,
      sizeBytes: show((f as { testo?: unknown } | null)?.testo).length,
      driveFileId: null,
      as: "copy" as const,
    })),
  };
  try {
    const { from, bounced } = checkSendNow(owner, input, { from: mailbox });
    return {
      ok: true,
      plan: { from, to, subject: args.subject, body: args.body, input, bounced },
    };
  } catch (error) {
    return refuse(asFailure(error, owner));
  }
}

/** L'email è tornata indietro: l'indirizzo non esiste. */
export const bouncedFailure = (to: string): EffectOutcome =>
  failed(
    "address_not_found",
    { code: "addressNotFound", params: { to } },
    `L'indirizzo «${to}» non esiste: l'email è tornata indietro.`,
  );

/**
 * «Avvia un'altra automazione»: quella da avviare, se si può. `chain`: le
 * automazioni della catena di avvii sopra questa, questa compresa.
 */
export function planStart(eff: ActionEffect, owner: string, chain: string[]): Planned<Automation> {
  const id = (eff.args as { automationId: string }).automationId;
  const target = state.automations.find((a) => a.id === id);
  if (!target || !canSeeAutomation(owner, target)) {
    return refuse(
      failed(
        "automation_not_found",
        { code: "automationNotFound" },
        "L'automazione da avviare non esiste o il proprietario non la vede.",
      ),
    );
  }
  // R-J21: avviarla è come «Avvia ora» — il proprietario deve poterla gestire.
  if (!canManageAutomation(owner, target)) {
    return refuse(
      failed(
        "permission_lost",
        { code: "cantManage", params: { owner: personName(owner), name: target.name } },
        `Permesso perso: il proprietario (${personName(owner)}) non può gestire «${target.name}».`,
      ),
    );
  }
  if (target.status !== "active") {
    return refuse(
      failed(
        "automation_not_active",
        { code: "automationNotActive", params: { name: target.name } },
        `«${target.name}» non è attiva: non è partita.`,
      ),
    );
  }
  if (chain.includes(target.id)) {
    return refuse(
      failed(
        "automation_cycle",
        { code: "automationCycle", params: { name: target.name } },
        `«${target.name}» è già in questa catena di avvii: niente cicli.`,
      ),
    );
  }
  if (chain.length >= CHAIN_MAX) {
    return refuse(
      failed(
        "chain_limit",
        { code: "chainLimit", params: { max: CHAIN_MAX } },
        `Limite raggiunto: al massimo ${CHAIN_MAX} automazioni in una catena di avvii.`,
      ),
    );
  }
  return { ok: true, plan: target };
}

// --- il progetto del cliente ------------------------------------------------------

export function resolveProject(
  eff: Extract<EffectRequest, { kind: "resolve_project" }>,
  owner: string,
): EffectOutcome {
  // La chiave normalizzata (`clientKeyOf` di shared): come la scrive la tabella.
  const key = clientKeyOf(eff.clientKey);
  const link = state.clientProjectLinks.find((l) => l.clientKey === key);
  // Un progetto che il proprietario non vede vale come uno che non c'è (R-G5).
  if (
    !link ||
    !state.projectsById.has(link.projectId) ||
    !visibleProjectIds(owner).has(link.projectId)
  )
    return { input: { kind: "effect_result", ok: false, error: PROJECT_NOT_FOUND } };
  return {
    input: { kind: "project_chosen", projectId: link.projectId },
    projectId: link.projectId,
  };
}
