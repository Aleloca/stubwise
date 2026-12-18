import type { AutomationFlow, AutomationSource, DataField, Step } from "./types.js";
import {
  DECISION_FIELDS,
  DRIVE_FOLDER_FIELDS,
  FIND_OUTPUT_FIELDS,
  START_FIELDS,
  STUBWISE_TRIGGER_FIELDS,
  TASK_OUTPUT_FIELDS,
  WAIT_REPLY_FIELDS,
  customTriggerFields,
  type AutomationCustomFields,
} from "./triggerFields.js";

// I percorsi (grammatica R-J5 in `model.ts`) e i dati visibili in un punto
// del flusso: li usano la validazione, il costruttore e il motore.

/**
 * I limiti di sicurezza del motore (Global Constraints del piano). R-J9:
 * `effectsPerRun` conta ogni azione e ogni chiamata a Claude di
 * un'esecuzione, anche attraverso cicli annidati (50 × 10 × … non scappa).
 */
export const AUTOMATION_LIMITS = {
  emailsPerRun: 20,
  forEachRounds: 50,
  repeatMax: 10,
  effectsPerRun: 200,
} as const;

/** Il massimo di giri di un `repeatUntil` a runtime: intero fra 0 e 10, 0 se non è un numero finito. */
export const repeatCap = (max: number): number =>
  Number.isFinite(max) ? Math.min(Math.max(Math.floor(max), 0), AUTOMATION_LIMITS.repeatMax) : 0;

/** I passi che contengono quello al percorso `path`, dal più esterno. */
export function ancestorsAt(steps: Step[], path: string): Step[] {
  const segs = path === "" ? [] : path.split("/");
  const out: Step[] = [];
  for (let k = 0; k + 1 < segs.length; k += 2) {
    const s = stepAt(steps, segs.slice(0, k + 1).join("/"));
    if (s) out.push(s);
  }
  return out;
}

export const joinPath = (base: string, seg: string) => (base === "" ? seg : `${base}/${seg}`);

/**
 * I passi di un'uscita di Claude. Solo le chiavi proprie dei rami: un nome
 * come «__proto__» o «constructor» non deve mai leggere il prototipo.
 */
export function branchOf(step: Extract<Step, { kind: "claude" }>, outcome: string): Step[] {
  return Object.prototype.hasOwnProperty.call(step.branches, outcome)
    ? (step.branches[outcome] ?? [])
    : [];
}

/** Le liste figlie di un passo, col segmento che le apre (i giri al giro 0). */
export function childLists(step: Step): { seg: string; steps: Step[] }[] {
  switch (step.kind) {
    case "condition":
      return [
        { seg: "then", steps: step.then },
        { seg: "else", steps: step.else },
      ];
    case "claude":
      return step.outcomes.map((o) => ({ seg: o, steps: branchOf(step, o) }));
    case "forEach":
      return [{ seg: "forEach[0]", steps: step.steps }];
    case "repeatUntil":
      return [
        { seg: "repeat[0]", steps: step.steps },
        { seg: "onLimit", steps: step.onLimit },
      ];
    default:
      return [];
  }
}

/** La lista figlia di `step` aperta dal segmento `seg`, o null. */
function childList(step: Step, seg: string): Step[] | null {
  if (step.kind === "condition" && (seg === "then" || seg === "else")) return step[seg];
  if (step.kind === "claude" && step.outcomes.includes(seg)) return branchOf(step, seg);
  if (step.kind === "forEach" && /^forEach\[\d+\]$/.test(seg)) return step.steps;
  if (step.kind === "repeatUntil" && /^repeat\[\d+\]$/.test(seg)) return step.steps;
  if (step.kind === "repeatUntil" && seg === "onLimit") return step.onLimit;
  return null;
}

/** Percorre un percorso: `kind: "step"` se finisce su un passo, `"list"` su una lista. */
function walk(
  steps: Step[],
  path: string,
): { kind: "step"; step: Step } | { kind: "list"; steps: Step[] } | null {
  if (path === "") return { kind: "list", steps };
  let list: Step[] | null = steps;
  let step: Step | null = null;
  for (const seg of path.split("/")) {
    if (list) {
      if (!/^\d+$/.test(seg)) return null;
      step = list[Number(seg)] ?? null;
      if (!step) return null;
      list = null;
    } else {
      list = childList(step!, seg);
      if (!list) return null;
    }
  }
  return list ? { kind: "list", steps: list } : { kind: "step", step: step! };
}

/** Il passo a cui porta un percorso, o null. */
export function stepAt(steps: Step[], path: string): Step | null {
  const w = walk(steps, path);
  return w?.kind === "step" ? w.step : null;
}

/** La lista a cui porta un percorso ("" = i passi del flusso), o null. */
export function listAt(steps: Step[], base: string): Step[] | null {
  const w = walk(steps, base);
  return w?.kind === "list" ? w.steps : null;
}

/** Visita ogni passo dell'albero col suo percorso (giri al giro 0). */
export function visitSteps(
  steps: Step[],
  visit: (step: Step, path: string) => void,
  base = "",
): void {
  steps.forEach((step, i) => {
    const path = joinPath(base, String(i));
    visit(step, path);
    for (const child of childLists(step)) visitSteps(child.steps, visit, joinPath(path, child.seg));
  });
}

/** I dati che porta l'inizio. */
export function triggerFields(
  flow: AutomationFlow,
  sources: AutomationSource[],
  custom?: AutomationCustomFields,
): DataField[] {
  const t = flow.trigger;
  switch (t.kind) {
    case "source":
      return sources.find((s) => s.id === t.sourceId)?.fields ?? [];
    case "stubwise":
      // Sviluppo prodotti, fetta 4.1 (D3): i campi personalizzati del progetto, se chi chiama li conosce.
      return [...STUBWISE_TRIGGER_FIELDS[t.event], ...customTriggerFields(t.event, custom)];
    case "schedule":
    case "manual":
      return START_FIELDS;
  }
}

/** I dati che un passo scrive per chi viene dopo: i campi di Claude, la risposta attesa. */
function outputsOf(step: Step): DataField[] {
  if (step.kind === "claude") return step.fields;
  // Sviluppo prodotti, fetta 4.1 (D2): un «crea task» con un nome scrive i dati della task creata.
  if (step.kind === "createTask" && step.as && step.as.trim() !== "")
    return TASK_OUTPUT_FIELDS.map((f) => ({ ...f, key: `${step.as}.${f.key}`, label: `${f.label} · ${step.as}` }));
  // Sviluppo prodotti, fetta 4.2 (D9, D10).
  if (step.kind === "findTask" && step.as.trim() !== "")
    return FIND_OUTPUT_FIELDS.map((f) => ({ ...f, key: `${step.as}.${f.key}`, label: `${f.label} · ${step.as}` }));
  if (step.kind === "askDecision") return DECISION_FIELDS;
  if (step.kind === "createDriveFolder") return DRIVE_FOLDER_FIELDS;
  if (step.kind === "wait" && "replyTo" in step.for) return WAIT_REPLY_FIELDS;
  return [];
}

/**
 * Review PR #225, I2: il nome dei dati che un passo scrive (`<as>` di «crea
 * task» e «trova task», `decisione` di «chiedi una decisione») e i dati che
 * legge per farlo — i riferimenti dei suoi modelli e delle sue chiavi. Serve a
 * seguire un dato attraverso il passo (`claude_in_decision`, la tinta): chi ne
 * legge uno «di Claude» o non fidato scrive dati dello stesso genere.
 * `null` per i passi senza dati col nome.
 */
export function passThrough(step: Step): { root: string; refs: string[] } | null {
  const tpl = (t: string | null | undefined) => (t ? [...t.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]!) : []);
  const person = (p: unknown) => (p && typeof p === "object" && "personRef" in p ? [String((p as { personRef: unknown }).personRef)] : []);
  const keys = (...ks: (string | null | undefined)[]) => ks.filter((k): k is string => !!k && k.trim() !== "");
  if (step.kind === "createTask" && step.as && step.as.trim() !== "")
    return {
      root: step.as.trim(),
      refs: [
        ...tpl(step.title),
        ...tpl(step.description),
        ...person(step.assignee),
        ...(step.project.mode === "from_client" ? [step.project.clientRef] : []),
        ...keys(step.parentKey, step.milestoneKey, step.clientKey, step.startDate?.from, step.dueDate?.from, ...(step.blockedByKeys ?? [])),
        ...(step.fields ?? []).flatMap((f) => ("person" in f ? person(f.person) : tpl(f.value))),
      ],
    };
  if (step.kind === "findTask" && step.as.trim() !== "") return { root: step.as.trim(), refs: keys(step.milestoneKey) };
  // Sviluppo prodotti, fetta 5: il traguardo della cartella è una scelta.
  if (step.kind === "createDriveFolder") return { root: "cartella", refs: keys(step.milestoneKey) };
  if (step.kind === "askDecision")
    return { root: "decisione", refs: [...keys(step.taskKey), ...person(step.who), ...tpl(step.question), ...step.options.flatMap(tpl)] };
  return null;
}

/** I campi dell'elemento di un `forEach`, col prefisso `as` (R-J3). */
function itemFields(
  step: Extract<Step, { kind: "forEach" }>,
  list: DataField | undefined,
): DataField[] {
  if (list?.of) return list.of.map((f) => ({ ...f, key: `${step.as}.${f.key}` }));
  return [{ key: step.as, label: list?.label ?? step.as, type: "text" }];
}

export interface Scope {
  /** I dati visibili, per chiave (un campo ridichiarato vale col tipo più recente, R-J3). */
  fields: Map<string, DataField>;
  /** I passi già eseguiti prima di questo nel suo ramo (fratelli precedenti di ogni livello). */
  preceding: Step[];
}

/**
 * Cosa vede il passo al percorso `path`: i dati dell'inizio, gli output dei
 * passi precedenti nel ramo (i fratelli precedenti a ogni livello), i campi
 * di Claude dentro i suoi rami, la variabile di un `forEach` dentro i giri.
 * Gli output di passi annidati in un ramo fratello non contano: quel ramo
 * può non essere stato preso.
 */
export function scopeAt(
  flow: AutomationFlow,
  path: string,
  sources: AutomationSource[] = [],
  custom?: AutomationCustomFields,
): Scope {
  const fields = new Map<string, DataField>();
  const add = (fs: DataField[]) => {
    for (const f of fs) {
      fields.delete(f.key);
      fields.set(f.key, f);
    }
  };
  add(triggerFields(flow, sources, custom));
  const preceding: Step[] = [];
  let list: Step[] | null = flow.steps;
  let step: Step | null = null;
  for (const seg of path === "" ? [] : path.split("/")) {
    if (list) {
      const i = Number(seg);
      for (const s of list.slice(0, i)) {
        preceding.push(s);
        add(outputsOf(s));
      }
      step = list[i] ?? null;
      if (!step) break;
      list = null;
    } else {
      if (step!.kind === "claude") add(step!.fields);
      if (step!.kind === "forEach") add(itemFields(step!, fields.get(step!.list)));
      list = childList(step!, seg);
      if (!list) break;
    }
  }
  return { fields, preceding };
}

/** I dati che il passo al percorso `stepPath` può usare. */
export function availableFields(
  flow: AutomationFlow,
  stepPath: string,
  sources: AutomationSource[] = [],
  custom?: AutomationCustomFields,
): DataField[] {
  return [...scopeAt(flow, stepPath, sources, custom).fields.values()];
}
