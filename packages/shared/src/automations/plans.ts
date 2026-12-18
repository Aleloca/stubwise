import type { EffectRequest, EngineInput } from "./engine.js";
import type { Automation, ReasonCode, Step } from "./types.js";
import { CHAIN_MAX } from "./availability.js";
import { dayOf, ruleDate } from "./dateRules.js";

// I PIANI delle azioni della fetta 1 (area 7, R3): cosa farebbe un'azione,
// coi controlli dell'esecuzione vera, senza scrivere e senza leggere uno
// store. Il mondo (persone, ruoli, reparti, progetti, i controlli dei
// permessi del proprietario) arriva da fuori (`PlanWorld`): nel prototipo
// dallo store, nella prova della build app dal contesto del server, nel
// worker da un'istantanea del DB prima di ogni effetto. Una regola sola:
// l'esecuzione vera e la prova falliscono allo stesso passo, con lo stesso
// codice e la stessa motivazione. Spostato qui dal renderer
// (`domain/automations/planCore.ts`, che lo ri-esporta) per il worker.

/** Una persona come la leggono i piani. */
export interface PlanPerson {
  id: string;
  name: string;
  departmentIds: string[];
  isClaude?: boolean;
}

/** I fatti che i piani leggono: nessuno è una scrittura. */
export interface PlanWorld {
  person(id: string): PlanPerson | undefined;
  isDeactivated(personId: string): boolean;
  /** Chi ha il ruolo nel progetto, in ordine alfabetico. */
  holdersOfRole(projectId: string, role: string): string[];
  /** I membri del reparto che vedono il progetto (`null`: nessun progetto). */
  departmentRecipients(departmentId: string, projectId: string | null): string[];
  canSeeProject(personId: string, projectId: string): boolean;
  /** Archiviato, eliminato o mai esistito: per nessuno. */
  projectGone(projectId: string): boolean;
  /**
   * I controlli delle scritture di oggi, coi permessi del proprietario:
   * lanciano `forbidden`, `not_found` o un dato non valido.
   */
  checkNewTask(owner: string, input: { projectId: string; title: string }): void;
  checkNewMilestone(
    owner: string,
    projectId: string,
    input: { name: string; dueDate: string | null },
  ): void;
  checkNewRequest(owner: string, input: { projectId: string; title: string }): void;
  defaultDepartmentOf(personId: string): string | null;
  /**
   * Il progetto ha già un traguardo con questo nome (confronto esatto, come
   * `milestoneNameTaken` dell'esecutore). Assente = nessun nome noto.
   */
  milestoneNameTaken?(projectId: string, name: string): boolean;
  /**
   * Sviluppo prodotti, fetta 4.1 (D6): i riferimenti di un «crea task» ricco, come li vede il
   * proprietario. Assenti = non controllare (il chiamante controlla da sé).
   */
  /** Un tipo di task VIVO del progetto. */
  taskTypeLive?(projectId: string, taskTypeId: string): boolean;
  /** Una task del progetto che il proprietario vede. */
  taskVisible?(owner: string, projectId: string, taskId: string): boolean;
  /** Un traguardo del progetto. */
  milestoneInProject?(projectId: string, milestoneId: string): boolean;
  /** Un'azienda VIVA del progetto. */
  companyLive?(projectId: string, companyId: string): boolean;
  /** Il tipo (`CustomFieldType`) del campo vivo `key` del tipo di task; null = non c'è. */
  taskFieldType?(projectId: string, taskTypeId: string | null, key: string): string | null;
  /** La task esiste, ma in un altro progetto (review B8): `task_other_project`. */
  taskInOtherProject?(projectId: string, taskId: string): boolean;
  /**
   * Review B1: scrivere valori e legami di una task vuole `tickets.edit` nel
   * progetto, come dalle rotte. Lancia `forbidden` (→ `permission_lost`).
   */
  checkEditTasks?(owner: string, projectId: string): void;
  /**
   * Sviluppo prodotti, fetta 4.2: la task su cui agisce un passo, se il proprietario la
   * vede (la regola di `tickets.view_all`), col suo tipo; null = non c'è o
   * non la vede. Assente = non controllare.
   */
  taskOf?(owner: string, taskId: string): { projectId: string; taskTypeId: string | null } | null;
  /**
   * Sviluppo prodotti, fetta 4b: Claude incaricato. Il tipo di task è un'analisi
   * (`claude_work = 'analysis'`); l'utente di sistema Claude; `runs.start` del
   * proprietario nel progetto (lancia `forbidden`). Assenti = Claude non si
   * assegna (`claudeNotHere`).
   */
  taskTypeIsAnalysis?(projectId: string, taskTypeId: string): boolean;
  claudeId?(): string | null;
  checkStartRuns?(owner: string, projectId: string): void;
  /** Chi deve decidere vede la task (la regola di `canDecideOn`). */
  canDecideOn?(personId: string, taskId: string): boolean;
  /** Chiedere una decisione vuole `tickets.comment` nel progetto, come la rotta. */
  checkAskDecision?(owner: string, projectId: string): void;
  /** Registrare una decisione vuole `decisions.record` nel progetto, come la rotta. */
  checkRecordDecision?(owner: string, projectId: string): void;
  /** Uno stato del progetto. */
  statusInProject?(projectId: string, statusId: string): boolean;
}

export const personName = (w: PlanWorld, id: string | null) =>
  (id ? w.person(id)?.name : undefined) ?? id ?? "—";

/** Una persona vera (non Claude), se c'è. */
const notClaude = (w: PlanWorld, id: string) => {
  const p = w.person(id);
  return p && !p.isClaude ? p : undefined;
};

export interface EffectOutcome {
  input: EngineInput;
  /** Il progetto in cui l'effetto ha agito (entra in `projectIds` dell'esecuzione). */
  projectId?: string;
}

/**
 * Un effetto che non parte: il codice macchina (`error`), la motivazione
 * per l'interfaccia (`why`, tradotta e nella prova al condizionale) e la
 * prosa del registro (`reason`).
 */
export const failed = (error: string, why: ReasonCode, reason: string): EffectOutcome => ({
  input: { kind: "effect_result", ok: false, error, reason, why },
});

const DAY = 86_400_000;
const dateIn = (now: string, days: number | null): string | null =>
  days === null ? null : new Date(Date.parse(now) + days * DAY).toISOString().slice(0, 10);

/** Un errore di una scrittura di oggi, come codice dell'esecuzione. */
export function asFailure(w: PlanWorld, error: unknown, owner: string): EffectOutcome {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "forbidden" || message === "not_found") {
    return failed(
      "permission_lost",
      { code: "permissionLostHere", params: { owner: personName(w, owner) } },
      `Permesso perso: il proprietario (${personName(w, owner)}) non può più farlo in questo progetto.`,
    );
  }
  return failed(
    "invalid_input",
    { code: "invalidInput", params: { message } },
    `Dati non validi per il passo (${message}).`,
  );
}

/** Il progetto di un'azione, risolto dal motore. */
export function projectOfEffect(eff: Extract<EffectRequest, { args: unknown }>, a: Automation) {
  const t = eff.projectTarget;
  if (!t) return null;
  return t.mode === "own" ? a.projectId : t.projectId;
}

export type ActionEffect = Extract<EffectRequest, { args: unknown }>;

/** Un piano, o il fallimento con cui l'esecuzione vera si fermerebbe. */
export type Planned<T> = { ok: true; plan: T } | { ok: false; outcome: EffectOutcome };

export const refuse = (outcome: EffectOutcome) => ({ ok: false as const, outcome });

/** L'incaricato di «Crea task» e come è stato scelto (Global Constraints). */
export interface AssigneePlan {
  assigneeId: string | null;
  departmentId: string | undefined;
  by: "person" | "department" | "role" | "claude" | "none";
  role: string | null;
  /** La riga d'avviso del registro: nessuno ha il ruolo, la task nasce senza incaricato. */
  reason: string | undefined;
  /** Lo stesso avviso per l'interfaccia (B1). */
  why?: ReasonCode;
}

/**
 * Claude incaricato da un'automazione (sviluppo prodotti, fetta 4b;
 * `docs/invariants/automations.md`): solo su una task di un tipo «analisi»
 * (`claude_not_analysis`), col `runs.start` del proprietario nel progetto, e
 * solo dove il mondo lo sa dire (altrimenti `claudeNotHere`). Il lavoro parte
 * con l'effetto, nella sua transazione.
 */
export function claudeAssignment(w: PlanWorld, owner: string, projectId: string, taskTypeId: string | null | undefined): Planned<{ claudeId: string }> {
  const claudeId = w.claudeId?.() ?? null;
  if (!w.taskTypeIsAnalysis || !claudeId) {
    return refuse(failed("invalid_input", { code: "claudeNotHere" }, "Assegnare a Claude da un'automazione non è possibile qui."));
  }
  if (!taskTypeId || !w.taskTypeIsAnalysis(projectId, taskTypeId)) {
    return refuse(failed("invalid_input", { code: "claudeNotAnalysis" }, "Claude si assegna da un'automazione solo a una task di un tipo «analisi»."));
  }
  try {
    w.checkStartRuns?.(owner, projectId);
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  return { ok: true, plan: { claudeId } };
}

/**
 * Persona → lei (e il suo primo reparto); reparto → nessun incaricato, quel
 * reparto; ruolo nel progetto → il primo col ruolo in ordine alfabetico,
 * nessuno → senza incaricato e un avviso.
 */
export function resolveAssignee(
  w: PlanWorld,
  who: Exclude<Extract<Step, { kind: "createTask" }>["assignee"], { personRef: string }>,
  projectId: string,
): AssigneePlan {
  const firstDepartment = (id: string) => w.person(id)?.departmentIds[0];
  // Fetta 4b: Claude (i controlli del tipo e di `runs.start` li fa `claudeAssignment`).
  if (who && "claude" in who) return { assigneeId: w.claudeId?.() ?? null, departmentId: undefined, by: "claude", role: null, reason: undefined };
  // Il dato Persona è già letto dal motore (`resolvePerson`): qui arriva l'id, o vuoto.
  if (who && "personId" in who && !(w.person(who.personId) && !w.person(who.personId)!.isClaude)) {
    return {
      assigneeId: null,
      departmentId: undefined,
      by: "none",
      role: null,
      reason: "Il dato della persona è vuoto: la task nasce senza incaricato.",
      why: { code: "noAssignee" },
    };
  }
  if (who && "personId" in who) {
    return {
      assigneeId: who.personId,
      departmentId: firstDepartment(who.personId),
      by: "person",
      role: null,
      reason: undefined,
    };
  }
  if (who && "departmentId" in who) {
    return {
      assigneeId: null,
      departmentId: who.departmentId,
      by: "department",
      role: null,
      reason: undefined,
    };
  }
  if (who && "projectRole" in who) {
    const assigneeId = w.holdersOfRole(projectId, who.projectRole)[0] ?? null;
    return {
      assigneeId,
      departmentId: assigneeId ? firstDepartment(assigneeId) : undefined,
      by: "role",
      role: who.projectRole,
      reason: assigneeId
        ? undefined
        : `Nessuno ha il ruolo «${who.projectRole}» nel progetto: la task nasce senza incaricato.`,
      ...(assigneeId ? {} : { why: { code: "noRoleAssignee", params: { role: who.projectRole } } }),
    };
  }
  return { assigneeId: null, departmentId: undefined, by: "none", role: null, reason: undefined };
}

export interface TaskPlan {
  projectId: string;
  title: string;
  description: string;
  assignee: AssigneePlan;
  /** Il reparto della task: quello dell'incaricato o del passo, altrimenti il primo del proprietario. */
  departmentId: string | null;
  dueDate: string | null;
  /** Il codice del traguardo creato da un passo precedente (`milestoneRef`). */
  milestoneCode: string | null;
  /** Sviluppo prodotti, fetta 4.1 (D6): il «crea task» ricco. */
  taskTypeId: string | null;
  parentId: string | null;
  /** Un traguardo da un dato (`milestoneKey`); vince su `milestoneCode`. */
  milestoneId: string | null;
  blockedByIds: string[];
  clientId: string | null;
  startDate: string | null;
  /** I valori iniziali, già convertiti secondo il tipo del campo (le persone come id). */
  fields: { key: string; value: unknown }[];
}

/** Gli argomenti del «crea task» ricco, come li scrive `describe` (Sviluppo prodotti, fetta 4.1). */
interface RichTaskArgs {
  taskTypeId?: string | null;
  parentId?: string | null;
  milestoneId?: string | null;
  blockedByIds?: string[];
  clientId?: string | null;
  startDate?: { anchor: unknown; days: number } | null;
  dueDate?: { anchor: unknown; days: number } | null;
  fields?: ({ key: string; value: string } | { key: string; person: { personId: string } | { projectRole: string } })[];
}

const badDate = (which: "start" | "due") =>
  failed(
    "bad_date",
    { code: which === "start" ? "badStartDate" : "badDueDate" },
    `La data di partenza per ${which === "start" ? "l'inizio" : "la scadenza"} non è una data.`,
  );

/**
 * Il valore di un campo da un modello già compilato (Sviluppo prodotti, fetta 4.1, D6): vuoto =
 * nessun valore; un numero, una data o il resto come testo (scelta e azienda
 * sono l'id). `undefined` = non convertibile.
 */
export function fieldInitValue(type: string, raw: string): unknown {
  const v = raw.trim();
  if (v === "") return null;
  if (type === "number" || type === "currency") {
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) ? n : undefined;
  }
  if (type === "date") return dayOf(v) ?? undefined;
  if (type === "boolean") return v === "true" ? true : v === "false" ? false : undefined;
  if (type === "multi_choice") return v.split(",").map((x) => x.trim()).filter((x) => x !== "");
  if (type === "table") return undefined;
  return v;
}

export function planTask(
  w: PlanWorld,
  eff: ActionEffect,
  a: Automation,
  owner: string,
  now: string,
): Planned<TaskPlan> {
  const projectId = projectOfEffect(eff, a);
  const refused = projectRefusal(w, projectId, owner);
  if (refused || !projectId) return refused ?? refuse(unavailable());
  const args = eff.args as {
    title: string;
    description: string;
    // Il dato Persona è già letto dal motore (`resolvePerson`).
    assignee: Parameters<typeof resolveAssignee>[1];
    dueInDays: number | null;
    milestoneCode: string | null;
  };
  try {
    w.checkNewTask(owner, { projectId, title: args.title });
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  // Una persona fissa disattivata (area 9a) non si assegna: si decide qui, nel
  // piano, così la prova fallisce dove fallirebbe la vera e il proprietario
  // legge il motivo in parole (non il codice della scrittura).
  const who = args.assignee;
  if (who && "personId" in who && w.isDeactivated(who.personId)) {
    const name = personName(w, who.personId);
    return refuse(
      failed(
        "assignee_deactivated",
        { code: "assigneeDeactivated", params: { name } },
        `${name} è una persona disattivata: la task non le si può assegnare.`,
      ),
    );
  }
  const rich = eff.args as RichTaskArgs;
  if (who && "claude" in who) {
    const claude = claudeAssignment(w, owner, projectId, rich.taskTypeId);
    if (!claude.ok) return claude;
  }
  const assignee = resolveAssignee(w, args.assignee, projectId);
  // Review B1: valori e legami si scrivono con `tickets.edit`, come dalle rotte (niente scalata).
  if ((rich.fields?.length ?? 0) > 0 || rich.parentId || (rich.blockedByIds?.length ?? 0) > 0) {
    try {
      w.checkEditTasks?.(owner, projectId);
    } catch (error) {
      return refuse(asFailure(w, error, owner));
    }
  }
  const refs = planTaskRefs(w, rich, owner, projectId);
  if (!refs.ok) return refs;
  // D5: le date relative (giorni di calendario); `dueDate` vince su `dueInDays`.
  const startDate = rich.startDate ? ruleDate(rich.startDate.anchor, rich.startDate.days) : null;
  if (rich.startDate && startDate === null) return refuse(badDate("start"));
  // Review B3 (decisione di 46): senza regole `dueInDays` resta com'era (i flussi pubblicati non
  // cambiano); con una regola sul passo anche `dueInDays` conta i giorni a Roma, lo stesso orologio.
  const hasRule = !!(rich.startDate || rich.dueDate);
  const dueDate = rich.dueDate
    ? ruleDate(rich.dueDate.anchor, rich.dueDate.days)
    : hasRule && args.dueInDays !== null
      ? ruleDate(now, args.dueInDays)
      : dateIn(now, args.dueInDays);
  if (rich.dueDate && dueDate === null) return refuse(badDate("due"));
  if (startDate && dueDate && startDate > dueDate) {
    return refuse(failed("start_after_due", { code: "startAfterDue" }, "L'inizio viene dopo la scadenza."));
  }
  const fields = planFieldInits(w, rich, projectId);
  if (!fields.ok) return fields;
  return {
    ok: true,
    plan: {
      projectId,
      title: args.title,
      description: args.description,
      assignee,
      departmentId: assignee.departmentId ?? w.defaultDepartmentOf(owner),
      dueDate,
      milestoneCode: args.milestoneCode,
      ...refs.plan,
      startDate,
      fields: fields.plan,
    },
  };
}

type TaskRefs = Pick<TaskPlan, "taskTypeId" | "parentId" | "milestoneId" | "blockedByIds" | "clientId">;

/** I riferimenti per id (D6): un dato vuoto o un oggetto che non c'è fermano il passo. */
function planTaskRefs(w: PlanWorld, rich: RichTaskArgs, owner: string, projectId: string): Planned<TaskRefs> {
  const taskTypeId = rich.taskTypeId ?? null;
  if (taskTypeId && w.taskTypeLive && !w.taskTypeLive(projectId, taskTypeId)) {
    return refuse(failed("invalid_input", { code: "taskTypeGone" }, "Il tipo di task del passo non c'è più."));
  }
  // Review B6: i bloccanti senza doppioni e senza il padre (il blocco del padre si eredita già).
  const parentId = rich.parentId ?? null;
  const blockedByIds = [...new Set(rich.blockedByIds ?? [])].filter((id) => id !== parentId);
  const tasks = [...(parentId !== null ? [parentId] : []), ...blockedByIds];
  for (const id of tasks) {
    if (id !== "" && w.taskInOtherProject?.(projectId, id)) {
      return refuse(failed("task_other_project", { code: "taskOtherProject" }, "Una task indicata dal passo è di un altro progetto."));
    }
    if (id === "" || (w.taskVisible && !w.taskVisible(owner, projectId, id))) {
      return refuse(failed("task_not_found", { code: "taskNotFound" }, "Una task indicata dal passo (padre o bloccante) non c'è o non è di questo progetto."));
    }
  }
  const milestoneId = rich.milestoneId ?? null;
  if (milestoneId !== null && (milestoneId === "" || (w.milestoneInProject && !w.milestoneInProject(projectId, milestoneId)))) {
    return refuse(failed("milestone_not_found", { code: "milestoneNotFound" }, "Il traguardo indicato non c'è o non è di questo progetto."));
  }
  const clientId = rich.clientId ?? null;
  if (clientId !== null && (clientId === "" || (w.companyLive && !w.companyLive(projectId, clientId)))) {
    return refuse(failed("invalid_input", { code: "companyGone" }, "L'azienda indicata non c'è o non è più attiva nel progetto."));
  }
  return {
    ok: true,
    plan: { taskTypeId, parentId, milestoneId, blockedByIds, clientId },
  };
}

/** I valori iniziali (D6), convertiti secondo il tipo del campo; un campo che il tipo non ha ferma il passo. */
function planFieldInits(w: PlanWorld, rich: RichTaskArgs, projectId: string): Planned<{ key: string; value: unknown }[]> {
  const out: { key: string; value: unknown }[] = [];
  for (const f of rich.fields ?? []) {
    const type = w.taskFieldType ? w.taskFieldType(projectId, rich.taskTypeId ?? null, f.key) : "text";
    if (type === null) {
      return refuse(failed("invalid_input", { code: "unknownTaskField", params: { key: f.key } }, `Il tipo di task non ha il campo «${f.key}».`));
    }
    if ("person" in f) {
      const who = f.person;
      const id = "personId" in who ? who.personId : (w.holdersOfRole(projectId, who.projectRole)[0] ?? "");
      if (id) out.push({ key: f.key, value: id });
      continue;
    }
    const value = fieldInitValue(type, f.value);
    if (value === undefined) {
      return refuse(failed("invalid_input", { code: "badFieldValue", params: { key: f.key } }, `Il valore per «${f.key}» non va bene per il campo.`));
    }
    if (value !== null) out.push({ key: f.key, value });
  }
  return { ok: true, plan: out };
}

export interface MilestonePlan {
  projectId: string;
  name: string;
  dueDate: string | null;
}

export function planMilestone(
  w: PlanWorld,
  eff: ActionEffect,
  a: Automation,
  owner: string,
  now: string,
): Planned<MilestonePlan> {
  const projectId = projectOfEffect(eff, a);
  const refused = projectRefusal(w, projectId, owner);
  if (refused || !projectId) return refused ?? refuse(unavailable());
  const args = eff.args as { name: string; dueInDays: number | null };
  const plan = { projectId, name: args.name, dueDate: dateIn(now, args.dueInDays) };
  try {
    w.checkNewMilestone(owner, projectId, { name: plan.name, dueDate: plan.dueDate });
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  // Il nome è unico per progetto: «esiste già» è un dato non valido, come nell'esecutore.
  if (w.milestoneNameTaken?.(projectId, plan.name)) {
    return refuse(
      failed(
        "invalid_input",
        { code: "milestoneExists", params: { name: plan.name } },
        `Un traguardo «${plan.name}» esiste già nel progetto.`,
      ),
    );
  }
  return { ok: true, plan };
}

export interface RequestPlan {
  projectId: string;
  title: string;
  description: string;
}

export function planRequest(
  w: PlanWorld,
  eff: ActionEffect,
  a: Automation,
  owner: string,
): Planned<RequestPlan> {
  const projectId = projectOfEffect(eff, a);
  const refused = projectRefusal(w, projectId, owner);
  if (refused || !projectId) return refused ?? refuse(unavailable());
  const args = eff.args as { title: string; description: string };
  try {
    w.checkNewRequest(owner, { projectId, title: args.title });
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  return { ok: true, plan: { projectId, title: args.title, description: args.description } };
}

export interface NotifyPlan {
  /**
   * Chi riceve l'avviso, uno per persona: la persona, il primo col ruolo, o
   * i membri del reparto che vedono il progetto del passo (area 10b).
   */
  personIds: string[];
  /** Il progetto del passo, o nessuno (una generale che non ne ha risolto uno). */
  projectId: string | null;
  text: string;
}

type NotifyWho = { personId: string } | { projectRole: string } | { departmentId: string };

export function planNotify(
  w: PlanWorld,
  eff: ActionEffect,
  a: Automation,
  owner: string,
): Planned<NotifyPlan> {
  const args = eff.args as { who: NotifyWho; text: string };
  // Il progetto del passo: quello dell'automazione, o uno risolto; una generale senza
  // progetto avvisa senza progetto (mai un progetto preso a caso fra quelli toccati).
  const projectId = projectOfEffect(eff, a) ?? a.projectId;
  // Come gli altri effetti: coi permessi del proprietario, che deve vedere il progetto del passo.
  const refused = projectId ? projectRefusal(w, projectId, owner) : null;
  if (refused) return refused;
  // Un reparto: ogni membro che vede il progetto, e nessun altro (R-G5). Chi non lo
  // vede non si nomina nemmeno nel motivo del fallimento.
  if ("departmentId" in args.who) {
    const personIds = w.departmentRecipients(args.who.departmentId, projectId);
    if (personIds.length === 0) {
      return refuse(
        failed(
          "no_recipient",
          { code: "noDepartmentRecipient" },
          "Nessuno del reparto vede il progetto: non c'è nessuno da avvisare.",
        ),
      );
    }
    return { ok: true, plan: { personIds, projectId, text: args.text } };
  }
  // Un ruolo: la prima persona col ruolo nel progetto, in ordine alfabetico (come «Crea task»).
  const personId =
    "projectRole" in args.who
      ? projectId
        ? (w.holdersOfRole(projectId, args.who.projectRole)[0] ?? "")
        : ""
      : args.who.personId;
  const person = notClaude(w, personId);
  if (!personId || !person) {
    return refuse(
      "projectRole" in args.who
        ? failed(
            "no_recipient",
            {
              code: projectId ? "noRoleHolder" : "noRoleProject",
              params: { role: args.who.projectRole },
            },
            projectId
              ? `Nessuno ha il ruolo «${args.who.projectRole}» nel progetto: non c'è nessuno da avvisare.`
              : `Senza un progetto non c'è un «${args.who.projectRole}» da avvisare.`,
          )
        : failed(
            "no_recipient",
            { code: "noRecipient" },
            "Non c'è nessuno da avvisare: il dato della persona è vuoto.",
          ),
    );
  }
  if (projectId && !w.canSeeProject(person.id, projectId)) {
    return refuse(
      failed(
        "recipient_cant_see",
        { code: "recipientCantSee", params: { name: person.name } },
        `${person.name} non vede il progetto: l'avviso non parte.`,
      ),
    );
  }
  return { ok: true, plan: { personIds: [person.id], projectId, text: args.text } };
}

/**
 * «Avvia un'altra automazione» (area 7, F4, S6): i fatti dell'automazione da
 * avviare come li vede il PROPRIETARIO di chi avvia. `null` = non esiste.
 */
export interface StartTarget {
  id: string;
  name: string;
  status: Automation["status"];
  /** Il proprietario di chi avvia la vede (R-G5: una che non vede vale come una che non c'è). */
  visibleToOwner: boolean;
  /** …e può gestirla (R-J21: avviarla è come «Avvia ora»). */
  manageableByOwner: boolean;
}

/**
 * Il piano di un «avvia un'altra» (la regola di `planStart` del prototipo, in
 * un posto per prototipo ed esecutore): esiste e il proprietario la vede, la
 * può gestire, è accesa, non è già nella catena (`chain`: le automazioni
 * della catena di avvii sopra questa, questa compresa — niente cicli) e la
 * catena non è già a {@link CHAIN_MAX}.
 */
export function planStartAutomation(target: StartTarget | null, ownerName: string, chain: readonly string[]): Planned<StartTarget> {
  if (!target || !target.visibleToOwner) {
    return refuse(failed("automation_not_found", { code: "automationNotFound" }, "L'automazione da avviare non esiste o il proprietario non la vede."));
  }
  if (!target.manageableByOwner) {
    return refuse(
      failed("permission_lost", { code: "cantManage", params: { owner: ownerName, name: target.name } }, `Permesso perso: il proprietario (${ownerName}) non può gestire «${target.name}».`),
    );
  }
  if (target.status !== "active") {
    return refuse(failed("automation_not_active", { code: "automationNotActive", params: { name: target.name } }, `«${target.name}» non è attiva: non è partita.`));
  }
  if (chain.includes(target.id)) {
    return refuse(failed("automation_cycle", { code: "automationCycle", params: { name: target.name } }, `«${target.name}» è già in questa catena di avvii: niente cicli.`));
  }
  if (chain.length >= CHAIN_MAX) {
    return refuse(failed("chain_limit", { code: "chainLimit", params: { max: CHAIN_MAX } }, `Limite raggiunto: al massimo ${CHAIN_MAX} automazioni in una catena di avvii.`));
  }
  return { ok: true, plan: target };
}

/** L'automazione avviata non può partire (troppe esecuzioni in corso, `startRun` → null). */
export const runLimitFailure = (name: string): EffectOutcome =>
  failed(
    "run_limit",
    { code: "runLimit", params: { name } },
    `«${name}» ha già troppe esecuzioni in corso.`,
  );

/**
 * Area 9c ([PX 5], confermata dal maintainer): il progetto del passo non
 * c'è più per nessuno — archiviato, eliminato (il passo resta senza id,
 * `purge.ts`) o mai esistito. Il passo non si fa e l'esecuzione finisce non
 * riuscita, con la frase neutra: nessun codice né nome del progetto.
 */
export const projectGone = (w: PlanWorld, projectId: string | null): boolean => {
  if (!projectId) return true;
  return w.projectGone(projectId);
};

export const unavailable = () =>
  failed(
    "project_unavailable",
    { code: "projectUnavailable" },
    "Il progetto del passo non è più disponibile.",
  );

/** Il progetto del passo: non più disponibile, o che il proprietario non vede più. */
export const projectRefusal = (w: PlanWorld, projectId: string | null, owner: string) =>
  projectGone(w, projectId)
    ? refuse(unavailable())
    : !w.canSeeProject(owner, projectId!)
      ? refuse(lost(w, owner))
      : null;

const lost = (w: PlanWorld, owner: string) =>
  failed(
    "permission_lost",
    { code: "permissionLost", params: { owner: personName(w, owner) } },
    `Permesso perso: il proprietario (${personName(w, owner)}) non vede più il progetto del passo.`,
  );

// --- Sviluppo prodotti, fetta 4.2: trova task, chiedi e registra una decisione, aggiorna task ---

const taskNotFound = () =>
  failed("task_not_found", { code: "stepTaskNotFound" }, "La task indicata dal passo non c'è, o il proprietario non la vede.");
const taskOtherProject = () =>
  failed("task_other_project", { code: "taskOtherProject" }, "La task indicata dal passo è di un altro progetto.");

/**
 * La task di un passo (D8, D9): un dato vuoto o una task che il proprietario
 * non vede è `task_not_found`; in un'automazione di progetto, una task di un
 * altro progetto è `task_other_project`; poi il progetto deve esserci ancora.
 */
function planSubject(w: PlanWorld, taskId: string, a: Automation, owner: string): Planned<{ projectId: string; taskTypeId: string | null }> {
  if (taskId.trim() === "") return refuse(taskNotFound());
  const task = w.taskOf ? w.taskOf(owner, taskId) : { projectId: a.projectId ?? "", taskTypeId: null };
  if (!task) return refuse(taskNotFound());
  if (a.projectId && task.projectId !== a.projectId) return refuse(taskOtherProject());
  const refused = projectRefusal(w, task.projectId, owner);
  if (refused) return refused;
  return { ok: true, plan: task };
}

/** Una persona di un passo nuovo, già letta dal motore: l'id, o il primo col ruolo nel progetto. */
const personOf = (w: PlanWorld, who: { personId: string } | { projectRole: string }, projectId: string): string =>
  "personId" in who ? who.personId : (w.holdersOfRole(projectId, who.projectRole)[0] ?? "");

export interface FindPlan {
  projectId: string;
  milestoneId: string | null;
  taskTypeId: string | null;
  openOnly: boolean;
}

/** «Trova task» (D9): nel progetto dell'automazione, che il proprietario vede ancora. */
export function planFindTask(w: PlanWorld, eff: ActionEffect, a: Automation, owner: string): Planned<FindPlan> {
  const projectId = a.projectId;
  const refused = projectRefusal(w, projectId, owner);
  if (refused || !projectId) return refused ?? refuse(unavailable());
  const args = eff.args as { milestoneId: string | null; taskTypeId: string | null; openOnly: boolean };
  if (args.milestoneId !== null && (args.milestoneId === "" || (w.milestoneInProject && !w.milestoneInProject(projectId, args.milestoneId)))) {
    return refuse(failed("milestone_not_found", { code: "milestoneNotFound" }, "Il traguardo indicato non c'è o non è di questo progetto."));
  }
  return { ok: true, plan: { projectId, milestoneId: args.milestoneId, taskTypeId: args.taskTypeId, openOnly: args.openOnly } };
}

/** Una task trovata, coi dati di `TASK_OUTPUT_FIELDS`. */
export type FoundTask = { id: string; codice: string; titolo: string; inizio: string; scadenza: string; "traguardo.id": string };

/**
 * L'esito di «trova task» (D9) dalle task trovate in ordine di numero: la
 * prima; più di una → una riga d'avviso; nessuna → `trovata = false` e i dati
 * vuoti, il flusso prosegue.
 */
export function findOutcome(found: readonly FoundTask[], projectId: string, count: number = found.length): EffectOutcome {
  const first = found[0];
  const fields = first
    ? { trovata: true, ...first }
    : { trovata: false, id: "", codice: "", titolo: "", inizio: "", scadenza: "", "traguardo.id": "" };
  const reason =
    count > 1
      ? `Trovate ${count} task: si usa la prima, ${first!.codice}.`
      : first === undefined
        ? "Nessuna task trovata."
        : undefined;
  return {
    input: { kind: "effect_result", ok: true, codes: first ? [first.codice] : [], fields, ...(reason ? { reason } : {}) },
    projectId,
  };
}

export interface AskDecisionPlan {
  projectId: string;
  taskId: string;
  askedOfId: string;
  question: string;
  options: string[];
}

/** «Chiedi una decisione» (D10): la task che il proprietario vede, a una persona vera che la vede. */
export function planAskDecision(w: PlanWorld, eff: ActionEffect, a: Automation, owner: string): Planned<AskDecisionPlan> {
  const args = eff.args as { taskId: string; who: { personId: string } | { projectRole: string }; question: string; options: string[] };
  const subject = planSubject(w, args.taskId, a, owner);
  if (!subject.ok) return subject;
  const { projectId } = subject.plan;
  try {
    w.checkAskDecision?.(owner, projectId);
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  const personId = personOf(w, args.who, projectId);
  const person = personId ? notClaude(w, personId) : undefined;
  if (!person || w.isDeactivated(person.id)) {
    return refuse(
      "projectRole" in args.who
        ? failed("no_recipient", { code: "noRoleDecider", params: { role: args.who.projectRole } }, `Nessuno ha il ruolo «${args.who.projectRole}» nel progetto: non c'è chi decide.`)
        : failed("no_recipient", { code: "noDecider" }, "Non c'è chi deve decidere: il dato della persona è vuoto, o non è una persona."),
    );
  }
  if (w.canDecideOn && !w.canDecideOn(person.id, args.taskId)) {
    return refuse(failed("decision_target_cannot_see", { code: "deciderCantSee", params: { name: person.name } }, `${person.name} non vede la task: la decisione non parte.`));
  }
  if (args.question.trim() === "") return refuse(failed("invalid_input", { code: "invalidInput", params: { message: "domanda vuota" } }, "La domanda è vuota."));
  return { ok: true, plan: { projectId, taskId: args.taskId, askedOfId: person.id, question: args.question.trim(), options: args.options.map((o) => o.trim()).filter((o) => o !== "") } };
}

export interface RecordDecisionPlan {
  projectId: string;
  taskId: string | null;
  title: string;
  decision: string;
  context: string | null;
  consequences: string | null;
  /** P4: chi ha risposto; null = nessuno (una decisione ritirata, o non indicato). */
  decidedById: string | null;
}

/** «Registra decisione» (D11): nel progetto della task, o in quello dell'automazione; `decisions.record` del proprietario. */
export function planRecordDecision(w: PlanWorld, eff: ActionEffect, a: Automation, owner: string): Planned<RecordDecisionPlan> {
  const args = eff.args as {
    title: string;
    decision: string;
    context: string;
    consequences: string;
    taskId: string | null;
    decidedBy: { personId: string } | { projectRole: string } | null;
  };
  let projectId = a.projectId;
  if (args.taskId !== null) {
    const subject = planSubject(w, args.taskId, a, owner);
    if (!subject.ok) return subject;
    projectId = subject.plan.projectId;
  } else {
    const refused = projectRefusal(w, projectId, owner);
    if (refused || !projectId) return refused ?? refuse(unavailable());
  }
  try {
    w.checkRecordDecision?.(owner, projectId!);
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  if (args.title.trim() === "" || args.decision.trim() === "") {
    return refuse(failed("invalid_input", { code: "invalidInput", params: { message: "titolo o decisione vuoti" } }, "Il titolo o la decisione sono vuoti."));
  }
  const id = args.decidedBy ? personOf(w, args.decidedBy, projectId!) : "";
  const decidedById = id && notClaude(w, id) ? id : null;
  const blankToNull = (v: string) => (v.trim() === "" ? null : v.trim());
  return {
    ok: true,
    plan: {
      projectId: projectId!,
      taskId: args.taskId,
      title: args.title.trim(),
      decision: args.decision.trim(),
      context: blankToNull(args.context),
      consequences: blankToNull(args.consequences),
      decidedById,
    },
  };
}

export interface UpdateTaskPlan {
  projectId: string;
  taskId: string;
  statusId: string | null;
  /** L'incaricato nuovo; `undefined` = non cambia. */
  assigneeId?: string;
  startDate: string | null;
  dueDate: string | null;
  fields: { key: string; value: unknown }[];
  /** Una riga d'avviso (nessuno col ruolo: l'incaricato non cambia). */
  reason?: string;
  /** Fetta 4b: l'incaricato è Claude, e il lavoro di analisi parte con l'effetto. */
  startClaude?: true;
}

/** «Aggiorna task» (D12): `tickets.edit` del proprietario; Claude solo su una task «analisi» (fetta 4b, `claudeAssignment`). */
export function planUpdateTask(w: PlanWorld, eff: ActionEffect, a: Automation, owner: string): Planned<UpdateTaskPlan> {
  const args = eff.args as {
    taskId: string;
    statusId: string | null;
    assignee: { personId: string } | { projectRole: string } | { claude: true } | null;
    startDate: { anchor: unknown; days: number } | null;
    dueDate: { anchor: unknown; days: number } | null;
    fields: RichTaskArgs["fields"];
  };
  const subject = planSubject(w, args.taskId, a, owner);
  if (!subject.ok) return subject;
  const { projectId, taskTypeId } = subject.plan;
  try {
    w.checkEditTasks?.(owner, projectId);
  } catch (error) {
    return refuse(asFailure(w, error, owner));
  }
  if (args.statusId && w.statusInProject && !w.statusInProject(projectId, args.statusId)) {
    return refuse(failed("invalid_input", { code: "statusGone" }, "Lo stato indicato non c'è più nel progetto."));
  }
  let assigneeId: string | undefined;
  let reason: string | undefined;
  let startClaude = false;
  if (args.assignee && "claude" in args.assignee) {
    const claude = claudeAssignment(w, owner, projectId, taskTypeId);
    if (!claude.ok) return claude;
    assigneeId = claude.plan.claudeId;
    startClaude = true;
  } else if (args.assignee) {
    const id = personOf(w, args.assignee, projectId);
    const p = id ? w.person(id) : undefined;
    if (p?.isClaude) return refuse(failed("invalid_input", { code: "claudeNotHere" }, "Assegnare a Claude da un'automazione non è ancora possibile."));
    if (p && w.isDeactivated(p.id)) {
      return refuse(failed("assignee_deactivated", { code: "assigneeDeactivated", params: { name: p.name } }, `${p.name} è una persona disattivata: la task non le si può assegnare.`));
    }
    if (p) assigneeId = p.id;
    else reason = "projectRole" in args.assignee ? `Nessuno ha il ruolo «${args.assignee.projectRole}» nel progetto: l'incaricato non cambia.` : "Il dato della persona è vuoto: l'incaricato non cambia.";
  }
  const startDate = args.startDate ? ruleDate(args.startDate.anchor, args.startDate.days) : null;
  if (args.startDate && startDate === null) return refuse(badDate("start"));
  const dueDate = args.dueDate ? ruleDate(args.dueDate.anchor, args.dueDate.days) : null;
  if (args.dueDate && dueDate === null) return refuse(badDate("due"));
  if (startDate && dueDate && startDate > dueDate) {
    return refuse(failed("start_after_due", { code: "startAfterDue" }, "L'inizio viene dopo la scadenza."));
  }
  const fields = planFieldInits(w, { taskTypeId, fields: args.fields ?? [] }, projectId);
  if (!fields.ok) return fields;
  return {
    ok: true,
    plan: {
      projectId,
      taskId: args.taskId,
      statusId: args.statusId,
      ...(assigneeId ? { assigneeId } : {}),
      startDate,
      dueDate,
      fields: fields.plan,
      ...(reason ? { reason } : {}),
      ...(startClaude ? { startClaude: true } : {}),
    },
  };
}
