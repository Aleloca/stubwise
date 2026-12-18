import type { TFunction } from "i18next";
import { availableFields, stepAt, visitSteps, SCHEDULE_DEFAULT_HOUR, type AutomationCustomFields } from "@stubwise/shared";
import type {
  AutomationFlow,
  AutomationRunRow,
  AutomationSourceView,
  AutomationTrigger,
  Condition,
  DataField,
  Operand,
  PersonTarget,
  ReasonCode,
  RunLogEntry,
  Step,
} from "../../data/types";
import { displayClock, formatDate } from "../../notifications/time";
import { numberAt } from "./numbering";
import { REQUEST_LEVELS } from "../../data/types";

// Le parole delle Automations: l'inizio, i passi, le condizioni, la frase di
// «adesso» di un'esecuzione. Tutto da template i18n e dai dati della riga:
// nessuna frase scritta dal modello (shape automations.md §7), salvo la
// motivazione di Claude, che è sua e si mostra come tale.

/** I nomi che le frasi citano, risolti dalla pagina (persone, progetti, sorgenti, reparti). */
export interface Names {
  person(id: string | null | undefined): string;
  project(id: string | null | undefined): { code: string; name: string } | null;
  source(id: string): AutomationSourceView | undefined;
  department(id: string): string;
}

// --- l'inizio ---------------------------------------------------------------------

/** Il giorno della settimana di una RRULE (`MO`…), nella lingua di chi legge. */
function weekday(code: string, language: string): string | null {
  const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
  const i = days.indexOf(code);
  if (i < 0) return null;
  // Il 5 gennaio 2026 è un lunedì.
  return new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 0, 5 + i)),
  );
}

/** «Every Monday at 9:00», «Every day at 8:30»; una regola che non so leggere: «On a schedule». */
export function scheduleWords(rule: string, t: TFunction, language: string): string {
  const parts = Object.fromEntries(
    rule.split(";").map((p) => p.split("=") as [string, string]),
  ) as Record<string, string | undefined>;
  const time = `${Number(parts.BYHOUR ?? SCHEDULE_DEFAULT_HOUR)}:${String(Number(parts.BYMINUTE ?? 0)).padStart(2, "0")}`;
  if (parts.FREQ === "DAILY") return t("automations.trigger.daily", { time });
  if (parts.FREQ === "WEEKLY" && parts.BYDAY) {
    const day = weekday(parts.BYDAY.split(",")[0]!, language);
    if (day) return t("automations.trigger.weekly", { day, time });
  }
  if (parts.FREQ === "MONTHLY" && parts.BYMONTHDAY) {
    return t("automations.trigger.monthly", { day: parts.BYMONTHDAY, time });
  }
  return t("automations.trigger.schedule");
}

/** L'inizio in parole: «When a deal is won on Audin», «Every Monday at 9:00», «Started by hand». */
export function triggerWords(
  trigger: AutomationTrigger,
  names: Names,
  t: TFunction,
  language: string,
  projectId: string | null = null,
): string {
  switch (trigger.kind) {
    case "source": {
      const source = names.source(trigger.sourceId)?.name ?? t("automations.trigger.aSource");
      return trigger.event === "deal_won"
        ? t("automations.trigger.dealWon", { source })
        : t("automations.trigger.webhook", { source });
    }
    case "stubwise": {
      const code = names.project(projectId)?.code;
      const base = t(`automations.trigger.stubwise.${trigger.event}`);
      return code && trigger.event !== "mail_received"
        ? t("automations.trigger.inProject", { what: base, code })
        : base;
    }
    case "schedule":
      return scheduleWords(trigger.rule, t, language);
    case "manual":
      return t("automations.trigger.manual");
  }
}

/**
 * L'inizio col suo filtro (area 10b, D3; shape claude-automations §3.6):
 * «When a request arrives in ACQ · urgency is high · from support is yes». Una
 * condizione per parte, dopo « · »; senza filtro, `triggerWords`.
 */
export function startWords(
  trigger: AutomationTrigger,
  names: Names,
  labels: Map<string, DataField>,
  t: TFunction,
  language: string,
  projectId: string | null = null,
): string {
  const base = triggerWords(trigger, names, t, language, projectId);
  if (trigger.kind !== "stubwise" || !trigger.filter) return base;
  const parts = trigger.filter.all ?? [trigger.filter];
  // Dentro la frase i dati tradotti hanno la loro forma, con l'articolo dove la
  // lingua lo vuole: «l'urgenza è alta», «urgency is high» (letta adesso).
  const inSentence = new Map(labels);
  for (const [key, word] of Object.entries(IN_SENTENCE_LABELS)) {
    const f = labels.get(key);
    if (f) inSentence.set(key, { ...f, label: t(word) });
  }
  const words = parts.map((c) => {
    const w = conditionWords(c, inSentence, t);
    return w.charAt(0).toLocaleLowerCase(language) + w.slice(1);
  });
  return [base, ...words].join(" · ");
}

/** L'inizio come complemento: «by a deal won on Audin», «on schedule», «by hand». */
export function startedByWords(trigger: AutomationTrigger, names: Names, t: TFunction): string {
  switch (trigger.kind) {
    case "source": {
      const source = names.source(trigger.sourceId)?.name ?? t("automations.trigger.aSource");
      return trigger.event === "deal_won"
        ? t("automations.startedBy.dealWon", { source })
        : t("automations.startedBy.webhook", { source });
    }
    case "stubwise":
      return t(`automations.startedBy.stubwise.${trigger.event}`);
    case "schedule":
      return t("automations.startedBy.schedule");
    case "manual":
      return t("automations.startedBy.manual");
  }
}

/**
 * I problemi di un'automazione (shape §5): quelli della versione pubblicata
 * (un'attiva o in pausa: le esecuzioni si fermeranno lì) e quelli della bozza
 * (mai accesa, o la versione successiva). `blocking` sono quelli che fermano
 * l'azione primaria: accendere una bozza o pubblicare → la bozza; riaccendere
 * una in pausa → la pubblicata. Elenco, «Needs attention», toast e dialoghi
 * leggono tutti da qui.
 */
export function problemsOf(a: {
  status: "draft" | "active" | "paused";
  hasDraft: boolean;
  configErrorCount: number;
  liveErrorCount: number;
}) {
  const live = a.status === "draft" ? 0 : a.liveErrorCount;
  const draft = a.status === "draft" || a.hasDraft ? a.configErrorCount : 0;
  const blocking = a.status === "paused" ? live : a.status === "draft" || a.hasDraft ? draft : 0;
  return { live, draft, total: live + draft, blocking };
}

/** Quanti passi ha un flusso, rami compresi. */
export function stepCount(flow: AutomationFlow): number {
  let n = 0;
  visitSteps(flow.steps, () => (n += 1));
  return n;
}

/** I passi che fanno qualcosa con un'email: chi accende deve avere una casella. */
export function sendsEmail(flow: AutomationFlow): boolean {
  let yes = false;
  visitSteps(flow.steps, (s) => {
    if (s.kind === "sendEmail") yes = true;
  });
  return yes;
}

// --- i dati e le loro etichette ------------------------------------------------------

/**
 * Le etichette di tutti i dati di un flusso (inizio, campi di Claude, elementi
 * dei cicli, risposte attese), per chiave: le frasi citano l'etichetta, mai
 * la chiave (che resta nel tooltip).
 */
/**
 * Le etichette dei dati che si leggono nella lingua di chi guarda (ruling
 * T2, area 10b): «Urgency» / «Urgenza». Le altre restano quelle del dato.
 */
const LOCAL_FIELD_LABELS: Record<string, string> = {
  // Anche i dati della richiesta che il flusso di Claude (S1) mette nel
  // titolo e nel messaggio (review finale 10b, 4): gli altri inizi restano
  // quelli del dato (area 7).
  "richiesta.codice": "automations.fieldLabels.requestCode",
  "richiesta.titolo": "automations.fieldLabels.requestTitle",
  "richiesta.descrizione": "automations.fieldLabels.requestDescription",
  "richiesta.progetto": "automations.fieldLabels.requestProject",
  "richiesta.richiedente": "automations.fieldLabels.requester",
  "richiesta.urgenza": "automations.fieldLabels.urgency",
  "richiesta.dal_supporto": "automations.fieldLabels.fromSupport",
  // Sviluppo prodotti, fetta 4.1 (review D14): i dati nuovi dell'inizio.
  "task.id": "automations.fieldLabels.taskId",
  "task.tipo.id": "automations.fieldLabels.taskType",
  "task.tipo.nome": "automations.fieldLabels.taskTypeName",
  "task.traguardo.id": "automations.fieldLabels.taskMilestone",
  "task.traguardo.nome": "automations.fieldLabels.taskMilestoneName",
  "task.azienda.id": "automations.fieldLabels.taskCompany",
  "task.azienda.nome": "automations.fieldLabels.taskCompanyName",
  "task.azienda.ruoli": "automations.fieldLabels.taskCompanyRoles",
  "task.inizio": "automations.fieldLabels.taskStart",
  "task.scadenza": "automations.fieldLabels.taskDue",
  "traguardo.id": "automations.fieldLabels.milestoneId",
  "traguardo.data": "automations.fieldLabels.milestoneDate",
  // Sviluppo prodotti, fetta 5: i dati di «crea cartella Google».
  "cartella.url": "automations.fieldLabels.folderUrl",
  "cartella.nome": "automations.fieldLabels.folderName",
};

/** Gli stessi dati dentro una frase, con l'articolo dove la lingua lo vuole (area 10b). */
const IN_SENTENCE_LABELS: Record<string, string> = {
  "richiesta.urgenza": "automations.fieldLabels.inSentence.urgency",
  "richiesta.dal_supporto": "automations.fieldLabels.inSentence.fromSupport",
};

/** L'etichetta di un dato, tradotta in lettura dove c'è una traduzione. */
export function localFieldLabel(f: DataField, t: TFunction): string {
  const key = LOCAL_FIELD_LABELS[f.key];
  return key ? t(key) : f.label;
}

export function fieldLabels(
  flow: AutomationFlow,
  sources: AutomationSourceView[],
  t: TFunction,
  custom?: AutomationCustomFields,
): Map<string, DataField> {
  const out = new Map<string, DataField>();
  const add = (fs: DataField[]) => {
    for (const f of fs) if (!out.has(f.key)) out.set(f.key, { ...f, label: localFieldLabel(f, t) });
  };
  add(availableFields(flow, "", sources, custom));
  visitSteps(flow.steps, (step, path) => {
    add(availableFields(flow, path, sources, custom));
    if (step.kind === "claude") add(step.fields);
  });
  return out;
}

/** Un testo con `{{chiave}}` diviso in pezzi: testo e riferimenti (gettoni). */
export type TemplatePart = { text: string } | { ref: string; label: string };

export function templateParts(text: string, labels: Map<string, DataField>): TemplatePart[] {
  const out: TemplatePart[] = [];
  let last = 0;
  for (const m of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index) });
    const ref = m[1]!;
    out.push({ ref, label: labels.get(ref)?.label ?? ref });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Il testo di un modello con le etichette al posto dei riferimenti (per i nomi accessibili). */
export const templatePlain = (text: string, labels: Map<string, DataField>) =>
  templateParts(text, labels)
    .map((p) => ("text" in p ? p.text : p.label))
    .join("");

/** L'urgenza di una richiesta (area 10b): tre valori stabili, tradotti in lettura ([AU 9]). */
const URGENCIES = new Set<string>(REQUEST_LEVELS);

function operandWords(
  o: Operand | undefined,
  labels: Map<string, DataField>,
  t: TFunction,
  /** Il dato a sinistra del confronto: dice come leggere un valore («high» dell'urgenza). */
  leftRef?: string,
) {
  if (!o) return "";
  if ("ref" in o) return labels.get(o.ref)?.label ?? o.ref;
  if (o.value === true) return t("automations.condition.true");
  if (o.value === false) return t("automations.condition.false");
  if (leftRef === "richiesta.urgenza" && typeof o.value === "string" && URGENCIES.has(o.value))
    return t(`automations.builder.condition.urgency.${o.value}`);
  return t("automations.condition.quoted", { value: String(o.value ?? "") });
}

/** Una condizione in parole: «Reparto is “Development”», gruppi con «and» / «or». */
export function conditionWords(c: Condition, labels: Map<string, DataField>, t: TFunction): string {
  if (c.all)
    return c.all.map((x) => conditionWords(x, labels, t)).join(t("automations.condition.and"));
  if (c.any)
    return c.any.map((x) => conditionWords(x, labels, t)).join(t("automations.condition.or"));
  const left = operandWords(c.left, labels, t);
  const right = operandWords(
    c.right,
    labels,
    t,
    c.left && "ref" in c.left ? c.left.ref : undefined,
  );
  return t(`automations.condition.op.${c.op ?? "is"}`, { left, right });
}

// --- i passi in parole («How it works») -------------------------------------------

function projectWords(step: Step, names: Names, t: TFunction): string | null {
  if (!("project" in step)) return null;
  const p = step.project;
  if (p.mode === "from_client") return t("automations.steps.inClientProject");
  if (p.mode === "fixed") {
    if (p.unavailable) return t("projectEffects.automations.inUnavailable");
    const prj = names.project(p.projectId);
    return prj
      ? t("automations.steps.inProject", { code: prj.code })
      : t("automations.steps.inHiddenProject");
  }
  return null;
}

function assigneeWords(
  a: Extract<Step, { kind: "createTask" }>["assignee"],
  names: Names,
  t: TFunction,
): string {
  if (a === null) return t("automations.steps.unassigned");
  if ("personId" in a) return t("automations.steps.forPerson", { name: names.person(a.personId) });
  // Il dato Persona come gettone (`{{chiave}}`), che la UI rende con l'etichetta.
  if ("personRef" in a) return t("automations.steps.forPerson", { name: `{{${a.personRef}}}` });
  if ("departmentId" in a) {
    return t("automations.steps.forDepartment", { name: names.department(a.departmentId) });
  }
  // Fetta 4b: Claude incaricato (solo su una task «analisi»: il lavoro parte).
  if ("claude" in a) return t("automations.steps.forClaude");
  return t("automations.steps.forRole", {
    role: t(`automations.roles.${a.projectRole}`, a.projectRole),
  });
}

/** Chi deve decidere (`chi` dell'anteprima di «chiedi una decisione»): la persona, o il ruolo nel progetto. */
export function decidedByWords(chi: unknown, projectId: string | null, names: Names, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (typeof chi !== "string" || chi === "") return "";
  return chi.startsWith("ruolo:") ? roleWords(chi.slice("ruolo:".length), projectId, names, t) : names.person(chi);
}

/** Un ruolo nel progetto, in parole: «Project Lead of AUD», o «the project's Project Lead». */
export function roleWords(
  role: string,
  projectId: string | null,
  names: Names,
  t: (k: string, o?: Record<string, unknown>) => string,
): string {
  const name = t(`automations.roles.${role}`, { defaultValue: role });
  const code = names.project(projectId)?.code;
  return code
    ? t("automations.preview.roleIn", { role: name, code })
    : t("automations.steps.theRole", { role: name });
}

/** Chi avvisa un passo: la persona, il dato Persona come gettone, il ruolo nel progetto. */
export function personWords(who: PersonTarget, names: Names, t: TFunction): string {
  if ("personId" in who) return who.personId ? names.person(who.personId) : "";
  if ("personRef" in who) return who.personRef ? `{{${who.personRef}}}` : "";
  return t("automations.steps.theRole", {
    role: t(`automations.roles.${who.projectRole}`, who.projectRole),
  });
}

/**
 * La frase di un passo, con i riferimenti come `{{chiave}}` (la UI li rende
 * gettoni) e i dettagli dopo un « · ».
 */
export function stepSentence(
  step: Step,
  flow: AutomationFlow,
  names: Names,
  labels: Map<string, DataField>,
  t: TFunction,
  automationCode: (id: string) => string | null,
): { text: string; details: string[] } {
  const details: string[] = [];
  const project = projectWords(step, names, t);
  switch (step.kind) {
    case "createTask":
      details.push(assigneeWords(step.assignee, names, t));
      if (step.dueInDays !== null)
        details.push(t("automations.steps.dueIn", { count: step.dueInDays }));
      if (project) details.push(project);
      return { text: t("automations.steps.createTask", { title: step.title }), details };
    case "createMilestone":
      if (step.dueInDays !== null)
        details.push(t("automations.steps.dueIn", { count: step.dueInDays }));
      if (project) details.push(project);
      return { text: t("automations.steps.createMilestone", { name: step.name }), details };
    case "createRequest":
      if (project) details.push(project);
      return { text: t("automations.steps.createRequest", { title: step.title }), details };
    case "sendEmail":
      return {
        text: t("automations.steps.sendEmail", { subject: step.subject, to: step.to }),
        details,
      };
    case "notify":
      // Un reparto (area 10b): «Notify Support · department: “…”».
      if ("departmentId" in step.who)
        return {
          text: t("automations.steps.notifyDepartment", {
            name: names.department(step.who.departmentId),
            text: step.text,
          }),
          details,
        };
      return {
        text: t("automations.steps.notify", {
          who: personWords(step.who, names, t),
          text: step.text,
        }),
        details,
      };
    case "startAutomation":
      return {
        text: t("automations.steps.startAutomation", {
          code: automationCode(step.automationId) ?? t("automations.steps.anAutomation"),
        }),
        details,
      };
    case "wait": {
      const f = step.for;
      if ("days" in f) return { text: t("automations.steps.waitDays", { count: f.days }), details };
      if ("replyTo" in f) {
        const target = findStep(flow, f.replyTo);
        const subject = target?.kind === "sendEmail" ? target.subject : "";
        details.push(t("automations.steps.upTo", { count: f.maxDays }));
        return { text: t("automations.steps.waitReply", { subject }), details };
      }
      details.push(t("automations.steps.upTo", { count: f.maxDays }));
      return { text: t("automations.steps.waitTask"), details };
    }
    case "claude":
      return { text: t("automations.steps.claude", { instruction: step.instruction }), details };
    case "condition":
      return {
        text: t("automations.steps.condition", { when: conditionWords(step.when, labels, t) }),
        details,
      };
    case "forEach":
      return {
        text: t("automations.steps.forEach", {
          as: step.as || t("automations.builder.lane.item"),
          list: labels.get(step.list)?.label ?? step.list,
        }),
        details,
      };
    case "repeatUntil":
      return {
        text: t("automations.steps.repeatUntil", {
          until: conditionWords(step.until, labels, t),
          count: step.max,
        }),
        details,
      };
    // Sviluppo prodotti, fetta 4.2: le chiavi come gettoni (`{{chiave}}`), come gli altri riferimenti.
    case "findTask":
      if (step.milestoneKey) details.push(t("automations.steps.inMilestone", { milestone: `{{${step.milestoneKey}}}` }));
      if (step.openOnly) details.push(t("automations.steps.openOnly"));
      return { text: t("automations.steps.findTask", { as: step.as }), details };
    case "askDecision":
      details.push(t("automations.steps.noDeadline"));
      return { text: t("automations.steps.askDecision", { who: personWords(step.who, names, t), question: step.question }), details };
    case "recordDecision":
      if (step.decidedBy) details.push(t("automations.steps.decidedBy", { name: personWords(step.decidedBy, names, t) }));
      return { text: t("automations.steps.recordDecision", { title: step.title }), details };
    case "updateTask": {
      const count = [step.statusId, step.assignee, step.startDate, step.dueDate].filter(Boolean).length + (step.fields?.length ?? 0);
      details.push(t("automations.steps.changes", { count }));
      return { text: t("automations.steps.updateTask", { task: step.taskKey ? `{{${step.taskKey}}}` : "" }), details };
    }
    // Sviluppo prodotti, fetta 5: il traguardo come gettone; la crea il service account.
    case "createDriveFolder":
      details.push(t("automations.steps.byServiceAccount"));
      return { text: t("automations.steps.createDriveFolder", { milestone: step.milestoneKey ? `{{${step.milestoneKey}}}` : "" }), details };
  }
}

/** Un passo per id, in tutto l'albero. */
export function findStep(flow: AutomationFlow, id: string): Step | null {
  let found: Step | null = null;
  visitSteps(flow.steps, (s) => {
    if (s.id === id) found = s;
  });
  return found;
}

/** «Step 4 · Send email “Welcome”»: dove sta un problema, in parole (mai il percorso). */
export function positionWords(flow: AutomationFlow, path: string, t: TFunction): string {
  if (path === "trigger" || path === "") return t("automations.problems.atStart");
  const number = displayNumber(flow.steps, path);
  const step = stepAt(flow.steps, path.replace(/\[\d+\]/g, "[0]"));
  const name = step ? t(`automations.kind.${step.kind}`) : "";
  return t("automations.problems.at", { number, name });
}

/** Il numero di un passo, 1…N su tutto l'albero (R-J17, `numbering.ts`); "" se non c'è. */
export function displayNumber(steps: Step[], path: string): string {
  return String(numberAt(steps, path) ?? "");
}

// --- esecuzioni ---------------------------------------------------------------------

const DAY = 86_400_000;

/** I giorni interi fra due istanti (almeno 0). */
export const daysBetween = (from: string, to: string) =>
  Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / DAY));

/** Le cose create da un'esecuzione, per tipo: «6 tasks, 1 milestone, 2 emails». */
export function createdSummary(log: RunLogEntry[], t: TFunction): string {
  const counts = new Map<string, number>();
  for (const e of log) {
    if (e.outcome !== "ok") continue;
    for (const x of e.effects) counts.set(x.kind, (counts.get(x.kind) ?? 0) + 1);
  }
  return ["task", "milestone", "request", "email", "notification", "run"]
    .filter((k) => counts.has(k))
    .map((k) => t(`automations.created.${k}`, { count: counts.get(k)! }))
    .join(", ");
}

/**
 * La motivazione di una riga, un fallimento o un avviso nella lingua di chi
 * guarda (B1): dal codice, mai dalla prosa del registro. `would`: nella
 * prova, al condizionale («the email wouldn't be sent»), dove la frase lo
 * chiede. Un ruolo si dice con la sua parola.
 */
/** I parametri che sono il nome di una persona (`owner` in ogni motivo che lo ha). */
const PERSON_PARAMS: Record<string, string[]> = {
  assigneeDeactivated: ["owner", "name"],
  recipientCantSee: ["owner", "name"],
};

export function reasonWords(
  why: ReasonCode | null | undefined,
  t: TFunction,
  opts: { would?: boolean } = {},
): string | null {
  if (!why) return null;
  const params: Record<string, unknown> = { ...why.params };
  // R.1414 (revisione del lotto 2-3): il nome di chi chi guarda non conosce
  // arriva vuoto (prototipo) o non arriva (server, 72); la frase dice «Someone».
  for (const key of PERSON_PARAMS[why.code] ?? ["owner"])
    if (params[key] === "" || params[key] === undefined) params[key] = t("automations.someone");
  if (typeof params.role === "string")
    params.role = t(`automations.roles.${params.role}`, { defaultValue: params.role });
  // Il codice del mittente della Posta (`emailFailed`, F2) si dice in parole.
  // Sviluppo prodotti, fetta 5: il codice della cartella Google (quelli delle rotte) in parole.
  if (why.code === "driveFolder" && typeof params.error === "string")
    params.error = t(`automations.driveErrors.${params.error}`, { defaultValue: t("automations.driveErrors.other") });
  else if (typeof params.error === "string") params.error = errorWords(params.error, t);
  // Il guasto del provider di Claude (F3): il codice in parole, mai il testo grezzo.
  if ((why.code === "providerError" || why.code === "providerFailed") && typeof params.code === "string")
    params.code = t(`automations.providerCodes.${params.code}`, {
      defaultValue: t("automations.providerCodes.error"),
    });
  return t(`automations.reasons.${why.code}`, {
    ...params,
    ...(opts.would ? { context: "would" } : {}),
    defaultValue: t("automations.reasons.other"),
  });
}

/**
 * Il titolo di un'esecuzione come lo legge chi guarda: per chi non è il
 * proprietario di un'email d'inizio (R-J13) il livello dati lascia il solo
 * nome e `mailHidden`; qui si dice, nella sua lingua, che l'email è nascosta.
 */
export function runTitle(run: { title: string; mailHidden?: boolean }, t: TFunction): string {
  return run.mailHidden ? `${run.title} – ${t("automations.run.mailHidden")}` : run.title;
}

/** La parola di un codice d'errore (`permission_lost` → «permission lost»). */
export function errorWords(code: string | null, t: TFunction): string {
  return t(`automations.errors.${code ?? "other"}`, {
    defaultValue: t("automations.errors.other"),
  });
}

/** Il cliente dell'evento, se l'evento lo porta. */
export function clientOf(event: Record<string, unknown>): string | null {
  const c = event.cliente as { nome?: unknown } | undefined;
  return typeof c?.nome === "string" && c.nome ? c.nome : null;
}

/** L'ultima riga di un passo nel registro. */
const lastAt = (log: RunLogEntry[], path: string | null) =>
  path === null ? undefined : [...log].reverse().find((e) => e.path === path);

/**
 * La frase di adesso di un'esecuzione (shape §5): «Waiting for Rossi Srl to
 * reply · 3 days», «Matteo Conti must approve an email», «Failed at “Create
 * task”: permission lost», «Finished in 2 days · 6 tasks…».
 */
export function nowPhrase(run: AutomationRunRow, names: Names, t: TFunction, now: string): string {
  const step = lastAt(run.log, run.cursor);
  const kind = step?.kind && step.kind !== "trigger" ? step.kind : null;
  switch (run.status) {
    case "running":
      // Ferma al confine di un passo di Claude per un blocco d'istanza (area 9b, [EF 6]).
      if (run.aiWaiting) {
        const name = t(`automations.kind.${kind ?? "claude"}`);
        return run.aiWaiting.reason === "monthly_budget"
          ? t("instanceEffects.budget.runList", { step: name })
          : t("instanceEffects.queue.runList", { step: name });
      }
      return t("automations.now.running");
    case "waiting_approval": {
      const who = (run.pending?.approverIds ?? []).map((id) => names.person(id));
      const what = t(`automations.approvalOf.${kind ?? "other"}`, {
        defaultValue: t("automations.approvalOf.other"),
      });
      return who.length > 0
        ? t("automations.now.mustApprove", { who: who.join(", "), what })
        : t("automations.now.approval", { what });
    }
    case "waiting_project": {
      const owner = names.person(run.pending?.approverIds[0]);
      const client =
        (run.pending?.preview.clientName as string | undefined) ?? clientOf(run.event) ?? "";
      return t("automations.now.mustChoose", { who: owner, client });
    }
    case "waiting_event": {
      const since = step?.at ?? run.startedAt;
      const days = daysBetween(since, now);
      // Sviluppo prodotti, fetta 4.2 (D10, review 11): chi deve decidere.
      if (kind === "askDecision") {
        const who = decidedByWords(step?.input.chi, run.automationProjectId, names, t);
        return who ? t("automations.now.mustDecide", { who, count: days }) : t("automations.now.waitingDecision", { count: days });
      }
      const wait = step?.input as { replyTo?: string; days?: number; taskClosed?: string };
      if (wait?.replyTo) {
        const client = clientOf(run.event);
        return client
          ? t("automations.now.waitingReplyFrom", { client, count: days })
          : t("automations.now.waitingReply", { count: days });
      }
      if (wait?.taskClosed) return t("automations.now.waitingTask", { count: days });
      return t("automations.now.waitingTime", { count: days });
    }
    case "suspended":
      return t("automations.now.suspended", { code: run.automationCode });
    case "failed": {
      const failed = [...run.log].reverse().find((e) => e.outcome === "failed");
      const name =
        failed?.kind && failed.kind !== "trigger" ? t(`automations.kind.${failed.kind}`) : "";
      return name
        ? t("automations.now.failedAt", { step: name, error: errorWords(run.error, t) })
        : t("automations.now.failed", { error: errorWords(run.error, t) });
    }
    case "done": {
      const days = daysBetween(run.startedAt, run.endedAt ?? now);
      const created = createdSummary(run.log, t);
      const took =
        days === 0 ? t("automations.now.doneToday") : t("automations.now.doneIn", { count: days });
      return created ? `${took} · ${created}` : took;
    }
    case "cancelled": {
      const by = [...run.log]
        .reverse()
        .find((e) => e.outcome === "cancelled" || e.outcome === "rejected");
      if (run.error === "rejected" && by?.byId) {
        return t("automations.now.rejectedBy", { who: names.person(by.byId) });
      }
      return by?.byId
        ? t("automations.now.cancelledBy", { who: names.person(by.byId) })
        : t("automations.now.cancelled");
    }
  }
}

/** La data breve di un istante («Oct 23»). */
export const shortDate = (iso: string, language: string) => formatDate(iso, language);

/** L'ora «09:12» di un istante, nel fuso di chi guarda (`DISPLAY_TIME_ZONE`). */
export const clock = (iso: string, language: string): string => displayClock(iso, language);

const TERMINAL = new Set(["done", "failed", "cancelled"]);
/** Un'esecuzione finita (le fallite restano «da sistemare» finché qualcuno non agisce). */
export const isFinished = (status: string) => TERMINAL.has(status);

/**
 * R-J19: una versione non ancora provata — nessuna prova finita bene sulla
 * sua revisione di adesso (ogni salvataggio ne dà una nuova).
 */
export const isUntested = (v: { rev?: number | null; testedRev?: number | null }) =>
  v.testedRev === undefined || v.testedRev !== (v.rev ?? null);
