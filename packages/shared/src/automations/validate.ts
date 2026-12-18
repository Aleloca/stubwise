import { triggerKey, type AutomationAvailability } from "./availability.js";
import { untrustedTargets } from "./taint.js";
import type {
  Approval,
  AutomationFlow,
  AutomationSource,
  Condition,
  DataField,
  FieldType,
  ProjectTarget,
  Step,
} from "./types.js";
import {
  AUTOMATION_LIMITS,
  ancestorsAt,
  childLists,
  passThrough,
  reachingSteps,
  taskTexts,
  scopeAt,
  triggerFields,
  visitSteps,
  type Scope,
} from "./fields.js";
import { START_FIELDS, STUBWISE_TRIGGER_FIELDS, WAIT_REPLY_FIELDS, type AutomationCustomFields } from "./triggerFields.js";

// La validazione di un flusso: pura, la usano il costruttore (errori sul
// passo), la pubblicazione (un flusso con errori non si accende) e la prova.
// I percorsi sono quelli di R-J5, coi giri al giro 0; "trigger" per l'inizio
// e il modello del titolo, "" per il flusso intero.

export type FlowIssueCode =
  | "incomplete"
  | "unknown_ref"
  | "type_mismatch"
  | "approver_cant_see"
  | "department_cant_see"
  | "source_disconnected"
  | "limit"
  /** Un passo o un inizio che questa build non offre ancora (area 7, per fette). */
  | "not_available"
  /** Sceglie a chi o dove con un campo tinto senza chiedere l'approvazione (F3-1 = a). */
  | "untrusted_target"
  /** Sviluppo prodotti, fetta 4.1 (D8): un id di UN progetto (tipo, campi, azienda) in una generale o fuori dal progetto `own`. */
  | "project_only"
  /** Sviluppo prodotti, fetta 4.1 (review B7): il nome dei dati di un passo (`as`) non va: forma, riservato, già usato. */
  | "bad_name"
  /** Sviluppo prodotti, fetta 4.2 (D11): «registra decisione» cita un dato di Claude; il registro non è mai scritto dall'AI. */
  | "claude_in_decision";

export interface FlowIssue {
  path: string;
  code: FlowIssueCode;
  message: string;
}

// Uno solo per tutto il motore (era scritto uguale qui e in `preview.ts`).
export type { ApprovalWho } from "./preview.js";
import type { ApprovalWho } from "./preview.js";

export interface ValidateContext {
  sources: AutomationSource[];
  /** Chi approva vede il progetto del passo? `projectId` null = non noto prima dell'evento. */
  canApprove(who: ApprovalWho, projectId: string | null): boolean;
  /** Il progetto dell'automazione: null = generale; assente = non controllare `own`. */
  projectId?: string | null;
  /**
   * Qualcuno del reparto vede il progetto? (area 10b, «Avvisa» un reparto).
   * `projectId` null = non noto prima dell'evento (non si segnala).
   * Facoltativa: assente = non si segnala (il chiamante dei dati la passa).
   */
  departmentSees?(departmentId: string, projectId: string | null): boolean;
  /**
   * I passi e gli inizi che la build offre (la fetta 1: `AUTOMATION_F1_AVAILABILITY`):
   * fuori elenco è `not_available`. Assente = tutti (il prototipo).
   */
  available?: AutomationAvailability;
  /** Sviluppo prodotti, fetta 4.1 (D3): i campi personalizzati del progetto, per i dati dell'inizio. Assenti = nessuno. */
  customFields?: AutomationCustomFields;
  /**
   * Sviluppo prodotti, fetta 4.1 (review D4): le chiavi dei campi vivi di un tipo di task VIVO del
   * progetto; `null` = il tipo non c'è più (archiviato o di un altro progetto).
   * Assente = non controllare.
   */
  taskTypeFields?(taskTypeId: string): string[] | null;
}

const REF = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Le chiavi citate in un testo con `{{chiave}}`. */
export function templateRefs(text: string): string[] {
  return [...text.matchAll(REF)].map((m) => m[1]!);
}

const blank = (s: string) => s.trim() === "";

/** I livelli di rami di un flusso (shape builder [A 7]). */
export const MAX_NESTING = 5;

export function validateFlow(flow: AutomationFlow, ctx: ValidateContext): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const add = (path: string, code: FlowIssueCode, message: string) =>
    issues.push({ path, code, message });

  // --- ciò che la build offre (area 7, per fette) ----------------------------
  if (ctx.available) {
    const { steps, triggers } = ctx.available;
    if (!triggers.includes(triggerKey(flow.trigger)))
      add("trigger", "not_available", "Questo inizio non è ancora disponibile.");
    visitSteps(flow.steps, (step, path) => {
      if (!steps.includes(step.kind))
        add(path, "not_available", "Questo passo non è ancora disponibile.");
      else if (
        step.kind === "sendEmail" &&
        ctx.available?.emailAttachments === false &&
        (step.attachRefs?.length ?? 0) > 0
      )
        add(path, "not_available", "Gli allegati non sono ancora disponibili.");
    });
  }

  // --- i campi tinti usati come destinazione (F3-1 = a) -----------------------
  for (const t of untrustedTargets(flow, ctx.sources))
    if (!t.approved)
      add(t.path, "untrusted_target", "Usa un dato arrivato da fuori o scelto da Claude (per scegliere a chi o dove va, o in un testo del registro o di una domanda): deve chiedere l'approvazione.");

  // --- l'inizio e il titolo ---------------------------------------------------
  const t = flow.trigger;
  const startScope: Scope = {
    fields: new Map(triggerFields(flow, ctx.sources, ctx.customFields).map((f) => [f.key, f])),
    preceding: [],
  };
  if (t.kind === "source") {
    const source = ctx.sources.find((s) => s.id === t.sourceId);
    if (!source) add("trigger", "unknown_ref", "La sorgente dell'inizio non esiste più.");
    else if (source.status !== "connected") {
      add("trigger", "source_disconnected", `La sorgente «${source.name}» non è collegata.`);
    }
  }
  if (t.kind === "schedule" && blank(t.rule)) add("trigger", "incomplete", "Manca quando parte.");
  if (t.kind === "stubwise" && t.filter) checkCondition(t.filter, startScope, "trigger", add);
  if (blank(flow.titleTemplate)) add("trigger", "incomplete", "Manca il titolo delle esecuzioni.");
  checkRefs(flow.titleTemplate, startScope, "trigger", add);

  if (flow.steps.length === 0) add("", "incomplete", "Il flusso non ha passi.");

  // --- i passi ----------------------------------------------------------------
  const ids = new Set<string>();
  const asNames: string[] = [];
  const loopNames: string[] = [];
  const taskNames: { name: string; path: string }[] = [];
  const claudeKeys: string[] = [];
  visitSteps(flow.steps, (step, path) => {
    if (step.kind === "forEach" && !blank(step.as)) {
      asNames.push(step.as);
      loopNames.push(step.as);
    }
    if ((step.kind === "createTask" || step.kind === "findTask") && step.as && !blank(step.as)) {
      asNames.push(step.as);
      taskNames.push({ name: step.as.trim(), path });
    }
    if (step.kind === "claude") claudeKeys.push(...step.fields.map((f) => f.key));
  });
  const startRoots = startRootsOf(flow, ctx.sources);
  visitSteps(flow.steps, (step, path) => {
    if (step.kind === "claude") checkClaudeKeys(step, path, flow, asNames, add);
    if (blank(step.id) || ids.has(step.id)) {
      add(path, "incomplete", "Il passo non ha un identificativo unico.");
    }
    ids.add(step.id);
    if ((step.kind === "createTask" || step.kind === "findTask") && step.as && !blank(step.as))
      checkStepName(step.as.trim(), path, { startRoots, loopNames, claudeKeys, taskNames }, add);
    if (step.kind === "recordDecision") checkNoClaude(step, path, flow, add);
    checkStep(step, path, scopeAt(flow, path, ctx.sources, ctx.customFields), ctx, add);
    // Al massimo 5 livelli di rami (shape builder [A 7]): un passo più in
    // fondo, o un blocco al quinto livello che apre altri rami.
    const depth = path.split("/").filter((s) => !/^\d+$/.test(s)).length;
    // Claude conta come un blocco anche senza uscite (come `heightOf` nel costruttore).
    const opens = childLists(step).length > 0 || step.kind === "claude";
    if (depth > MAX_NESTING || (depth === MAX_NESTING && opens))
      add(path, "limit", `I rami arrivano al massimo a ${MAX_NESTING} livelli.`);
  });
  return issues;
}

type Add = (path: string, code: FlowIssueCode, message: string) => void;

/** Le chiavi che scrivono le attese e gli inizi: Claude non le può dichiarare. */
const RESERVED = ["risposta", "avvio"];
const under = (key: string, prefix: string) => key === prefix || key.startsWith(`${prefix}.`);

/**
 * Le chiavi dei campi di Claude: niente file (Claude non produce file), niente
 * chiavi riservate, niente collisioni con la variabile di un `forEach` (la
 * leggerebbe al posto del campo), e mai l'elenco del `forEach` che lo
 * contiene: gli elementi di un ciclo sono fissati all'ingresso.
 */
function checkClaudeKeys(
  step: Extract<Step, { kind: "claude" }>,
  path: string,
  flow: AutomationFlow,
  asNames: string[],
  add: Add,
): void {
  const all = step.fields.flatMap((f) => [f, ...(f.of ?? [])]);
  if (all.some((f) => f.type === "file")) {
    add(path, "type_mismatch", "Claude non può restituire un file.");
  }
  const lists = ancestorsAt(flow.steps, path).flatMap((s) =>
    s.kind === "forEach" ? [s.list] : [],
  );
  for (const { key } of step.fields) {
    if (blank(key)) continue;
    if (RESERVED.some((r) => under(key, r))) {
      add(path, "incomplete", `La chiave «${key}» è riservata.`);
    } else if (asNames.some((a) => under(key, a))) {
      add(path, "incomplete", `La chiave «${key}» si confonde con l'elemento di un «Per ogni».`);
    } else if (lists.includes(key)) {
      add(
        path,
        "incomplete",
        `«${key}» è l'elenco del «Per ogni» che contiene il passo: non si riscrive.`,
      );
    }
  }
}

function checkRefs(text: string, scope: Scope, path: string, add: Add): void {
  for (const ref of templateRefs(text)) {
    if (!scope.fields.has(ref))
      add(path, "unknown_ref", `Il dato «${ref}» non è disponibile in questo punto.`);
  }
}

/** Il dato Persona di un passo: la chiave di un dato di tipo persona che c'è in questo punto. */
function checkPersonRef(key: string, scope: Scope, path: string, add: Add): void {
  const f = scope.fields.get(key);
  if (!f) add(path, "unknown_ref", `Il dato «${key}» non è disponibile in questo punto.`);
  else if (f.type !== "person") add(path, "type_mismatch", `«${f.label}» non è una persona.`);
}

function requireText(values: [string, string][], path: string, add: Add): boolean {
  const missing = values.find(([, v]) => blank(v));
  if (missing) add(path, "incomplete", `Manca ${missing[0]}.`);
  return !missing;
}

/** Il passo `kind` con id `id` è fra quelli già eseguiti nel ramo? */
const precedes = (scope: Scope, kind: Step["kind"], id: string) =>
  scope.preceding.some((s) => s.kind === kind && s.id === id);

function projectOf(target: ProjectTarget | null, ctx: ValidateContext): string | null {
  if (target?.mode === "fixed") return target.projectId;
  if (target?.mode === "from_client") return null;
  return ctx.projectId ?? null;
}

function checkTarget(
  target: ProjectTarget,
  scope: Scope,
  path: string,
  ctx: ValidateContext,
  add: Add,
) {
  if (target.mode === "own" && ctx.projectId === null) {
    add(
      path,
      "incomplete",
      "Un'automazione generale non ha un progetto suo: scegli un progetto fisso o dal cliente.",
    );
  }
  if (target.mode === "fixed" && blank(target.projectId))
    add(path, "incomplete", "Manca il progetto.");
  if (target.mode === "from_client" && !scope.fields.has(target.clientRef)) {
    add(
      path,
      "unknown_ref",
      `Il dato «${target.clientRef}» per trovare il cliente non è disponibile.`,
    );
  }
}

function checkApproval(
  approval: Approval,
  target: ProjectTarget | null,
  path: string,
  ctx: ValidateContext,
  add: Add,
) {
  if (approval.mode !== "ask") return;
  const who = approval.who;
  if (
    ("personId" in who && blank(who.personId)) ||
    ("projectRole" in who && blank(who.projectRole))
  ) {
    add(path, "incomplete", "Manca chi approva.");
    return;
  }
  if (!ctx.canApprove(who, projectOf(target, ctx))) {
    add(path, "approver_cant_see", "Chi deve approvare non vede il progetto del passo.");
  }
}

function checkStep(step: Step, path: string, scope: Scope, ctx: ValidateContext, add: Add): void {
  switch (step.kind) {
    case "createTask": {
      requireText([["il titolo", step.title]], path, add);
      checkRefs(step.title, scope, path, add);
      checkRefs(step.description, scope, path, add);
      const a = step.assignee;
      // Fetta 4b: Claude si assegna solo con un tipo «analisi» (il tipo lo controlla l'esecuzione).
      if (a && "claude" in a) {
        if (!step.taskTypeId) add(path, "incomplete", "Claude si assegna solo a una task di un tipo «analisi»: scegli il tipo.");
      } else if (a && Object.values(a).some((v) => blank(v)))
        add(path, "incomplete", "Manca l'incaricato.");
      else if (a && "personRef" in a) checkPersonRef(a.personRef, scope, path, add);
      if (step.dueInDays !== null && step.dueInDays < 0)
        add(path, "incomplete", "La scadenza è nel passato.");
      if (step.milestoneRef !== null && !precedes(scope, "createMilestone", step.milestoneRef)) {
        add(path, "unknown_ref", "Il traguardo indicato non è creato da un passo precedente.");
      }
      checkTarget(step.project, scope, path, ctx, add);
      checkApproval(step.approval, step.project, path, ctx, add);
      checkRichTask(step, scope, path, ctx, add);
      return;
    }
    case "createMilestone":
      requireText([["il nome", step.name]], path, add);
      checkRefs(step.name, scope, path, add);
      checkTarget(step.project, scope, path, ctx, add);
      checkApproval(step.approval, step.project, path, ctx, add);
      return;
    case "createRequest":
      requireText([["il titolo", step.title]], path, add);
      checkRefs(step.title, scope, path, add);
      checkRefs(step.description, scope, path, add);
      checkTarget(step.project, scope, path, ctx, add);
      checkApproval(step.approval, step.project, path, ctx, add);
      return;
    case "sendEmail":
      requireText(
        [
          ["il destinatario", step.to],
          ["l'oggetto", step.subject],
          ["il testo", step.body],
        ],
        path,
        add,
      );
      for (const text of [step.to, step.subject, step.body]) checkRefs(text, scope, path, add);
      for (const ref of step.attachRefs ?? []) {
        const f = scope.fields.get(ref);
        if (!f) add(path, "unknown_ref", `L'allegato «${ref}» non è disponibile.`);
        else if (f.type !== "file") add(path, "type_mismatch", `«${f.label}» non è un file.`);
      }
      checkApproval(step.approval, null, path, ctx, add);
      return;
    case "notify": {
      const who = Object.values(step.who)[0] ?? "";
      requireText(
        [
          ["chi avvisare", who],
          ["il testo", step.text],
        ],
        path,
        add,
      );
      checkRefs(step.text, scope, path, add);
      if ("personRef" in step.who && !blank(step.who.personRef))
        checkPersonRef(step.who.personRef, scope, path, add);
      // Un ruolo si cerca nel progetto dell'automazione: una generale non ne ha.
      if ("projectRole" in step.who && ctx.projectId === null)
        add(path, "incomplete", "Un'automazione generale non ha un progetto: avvisa una persona.");
      // Un reparto: avvisa solo chi vede il progetto (R-G5), e nessuno lo vede è un errore.
      const projectId = ctx.projectId ?? null;
      if (
        "departmentId" in step.who &&
        !blank(step.who.departmentId) &&
        projectId !== null &&
        ctx.departmentSees &&
        !ctx.departmentSees(step.who.departmentId, projectId)
      )
        add(path, "department_cant_see", "Nessuno del reparto vede il progetto del passo.");
      checkApproval(step.approval, null, path, ctx, add);
      return;
    }
    case "startAutomation":
      requireText([["l'automazione da avviare", step.automationId]], path, add);
      checkApproval(step.approval, null, path, ctx, add);
      return;
    // Sviluppo prodotti, fetta 4.2 (D8–D12).
    case "findTask":
      if (requireText([["il nome dei dati", step.as]], path, add) && ctx.projectId === null)
        add(path, "project_only", "«Trova task» vale solo nel progetto dell'automazione.");
      if (step.milestoneKey !== null) {
        if (blank(step.milestoneKey)) add(path, "incomplete", "Manca il traguardo.");
        else checkKey(step.milestoneKey, scope, path, add);
      }
      if (step.taskTypeId && ctx.taskTypeFields?.(step.taskTypeId) === null)
        add(path, "unknown_ref", "Il tipo di task del passo non c'è più.");
      checkApproval(step.approval, null, path, ctx, add);
      return;
    // Sviluppo prodotti, fetta 5 (D3): la cartella del traguardo, col service account.
    case "createDriveFolder":
      if (ctx.projectId === null) add(path, "project_only", "«Crea cartella Google» vale solo nel progetto dell'automazione.");
      if (blank(step.milestoneKey)) add(path, "incomplete", "Manca il traguardo.");
      else checkKey(step.milestoneKey, scope, path, add);
      checkApproval(step.approval, null, path, ctx, add);
      return;
    case "askDecision": {
      const who = Object.values(step.who)[0] ?? "";
      requireText(
        [
          ["la task", step.taskKey],
          ["chi deve decidere", who],
          ["la domanda", step.question],
        ],
        path,
        add,
      );
      if (!blank(step.taskKey)) checkKey(step.taskKey, scope, path, add);
      if ("personRef" in step.who && !blank(step.who.personRef)) checkPersonRef(step.who.personRef, scope, path, add);
      if ("projectRole" in step.who && ctx.projectId === null)
        add(path, "incomplete", "Un'automazione generale non ha un progetto: chiedi a una persona.");
      for (const text of [step.question, ...step.options]) checkRefs(text, scope, path, add);
      if (step.options.some(blank)) add(path, "incomplete", "Un'opzione è vuota.");
      if (step.options.length > 8) add(path, "limit", "Al massimo 8 opzioni.");
      checkApproval(step.approval, null, path, ctx, add);
      return;
    }
    case "recordDecision": {
      requireText(
        [
          ["il titolo", step.title],
          ["la decisione", step.decision],
        ],
        path,
        add,
      );
      for (const text of [step.title, step.decision, step.context, step.consequences]) checkRefs(text, scope, path, add);
      if (step.taskKey !== null) {
        if (blank(step.taskKey)) add(path, "incomplete", "Manca la task.");
        else checkKey(step.taskKey, scope, path, add);
      } else if (ctx.projectId === null)
        add(path, "incomplete", "Un'automazione generale scrive la decisione nel progetto di una task: indica la task.");
      const d = step.decidedBy;
      if (d && Object.values(d).some((v) => blank(v))) add(path, "incomplete", "Manca chi ha deciso.");
      else if (d && "personRef" in d) checkPersonRef(d.personRef, scope, path, add);
      checkApproval(step.approval, null, path, ctx, add);
      return;
    }
    case "updateTask": {
      if (requireText([["la task", step.taskKey]], path, add)) checkKey(step.taskKey, scope, path, add);
      if (ctx.projectId === null) add(path, "project_only", "«Aggiorna task» vale solo nel progetto dell'automazione.");
      const a = step.assignee;
      // Fetta 4b: Claude va bene; che la task sia un'analisi lo controlla l'esecuzione.
      if (a && "claude" in a) {
        // niente da completare
      } else if (a && Object.values(a).some((v) => blank(v))) add(path, "incomplete", "Manca l'incaricato.");
      else if (a && "personRef" in a) checkPersonRef(a.personRef, scope, path, add);
      for (const rule of [step.startDate, step.dueDate]) {
        if (!rule) continue;
        if (!Number.isInteger(rule.days)) add(path, "incomplete", "I giorni di una data devono essere un numero intero.");
        if (rule.from !== "now") checkKey(rule.from, scope, path, add, "date");
      }
      for (const f of step.fields ?? []) {
        if (blank(f.key)) add(path, "incomplete", "Un valore non ha il campo.");
        if ("value" in f) checkRefs(f.value, scope, path, add);
        else if ("personRef" in f.person) checkPersonRef(f.person.personRef, scope, path, add);
      }
      if (!step.statusId && !a && !step.startDate && !step.dueDate && (step.fields?.length ?? 0) === 0)
        add(path, "incomplete", "Indica almeno cosa cambiare.");
      checkApproval(step.approval, null, path, ctx, add);
      return;
    }
    case "wait": {
      const w = step.for;
      if ("days" in w) {
        if (!(w.days > 0)) add(path, "incomplete", "L'attesa deve durare almeno un giorno.");
        return;
      }
      if (!(w.maxDays > 0)) add(path, "incomplete", "Manca il massimo di giorni dell'attesa.");
      if ("replyTo" in w && !precedes(scope, "sendEmail", w.replyTo)) {
        add(
          path,
          "unknown_ref",
          "L'email di cui aspettare la risposta non è mandata da un passo precedente.",
        );
      }
      if ("taskClosed" in w && !precedes(scope, "createTask", w.taskClosed)) {
        add(path, "unknown_ref", "La task da aspettare non è creata da un passo precedente.");
      }
      return;
    }
    case "claude": {
      requireText([["l'istruzione", step.instruction]], path, add);
      if (step.outcomes.length === 0 && step.fields.length === 0) {
        add(path, "incomplete", "Claude deve restituire almeno un'uscita o un campo.");
      }
      // Un nome tutto cifre si confonderebbe con l'indice di un passo nei percorsi (R-J5).
      // Nemmeno un nome di Object.prototype («__proto__», «constructor»): i rami sono un oggetto.
      const bad = (o: string) =>
        blank(o) || o.includes("/") || /^\d+$/.test(o.trim()) || o in Object.prototype;
      if (step.outcomes.some(bad) || new Set(step.outcomes).size !== step.outcomes.length) {
        add(path, "incomplete", "Le uscite devono avere nomi diversi, senza «/».");
      }
      if (step.fields.some((f) => blank(f.label) || (f.of ?? []).some((x) => blank(x.label))))
        add(path, "incomplete", "Un campo non ha il nome.");
      if (step.fields.some((f) => blank(f.key)))
        add(path, "incomplete", "Un campo non ha la chiave.");
      for (const ref of step.inputs) {
        if (!scope.fields.has(ref))
          add(path, "unknown_ref", `Il dato «${ref}» non è disponibile in questo punto.`);
      }
      for (const key of Object.keys(step.branches)) {
        if (!step.outcomes.includes(key))
          add(path, "unknown_ref", `Il ramo «${key}» non è un'uscita del passo.`);
      }
      return;
    }
    case "condition":
      checkCondition(step.when, scope, path, add);
      return;
    case "forEach": {
      if (
        !requireText(
          [
            ["l'elenco", step.list],
            ["il nome dell'elemento", step.as],
          ],
          path,
          add,
        )
      )
        return;
      if (/[./]/.test(step.as))
        add(path, "incomplete", "Il nome dell'elemento non può contenere «.» o «/».");
      const f = scope.fields.get(step.list);
      if (!f)
        add(path, "unknown_ref", `L'elenco «${step.list}» non è disponibile in questo punto.`);
      else if (f.type !== "list") add(path, "type_mismatch", `«${f.label}» non è un elenco.`);
      return;
    }
    case "repeatUntil":
      if (!Number.isInteger(step.max) || step.max < 1 || step.max > AUTOMATION_LIMITS.repeatMax) {
        add(path, "limit", `Il massimo di giri va da 1 a ${AUTOMATION_LIMITS.repeatMax}.`);
      }
      checkCondition(step.until, scope, path, add);
      return;
  }
}

/**
 * Sviluppo prodotti, fetta 4.2 (D11): «registra decisione» non cita mai un dato
 * di Claude — un suo campo, o l'elemento di un «per ogni» su un suo elenco
 * (anche più in fondo). Vale per i testi e per chi ha deciso: il registro
 * resta scritto da persone (`decisions-never-ai.test.ts`).
 */
function checkNoClaude(step: Extract<Step, { kind: "recordDecision" }>, path: string, flow: AutomationFlow, add: Add): void {
  const fromClaude: string[] = [];
  // Review della #227: solo i passi che girano prima; per `decisione` citata
  // direttamente conta l'ultimo «chiedi» (`lastAsks`), sotto.
  const { steps: context, lastAsks } = reachingSteps(flow.steps, path);
  for (const s of context) {
    if (s.kind === "claude") fromClaude.push(...s.fields.map((f) => f.key).filter((k) => !blank(k)));
  }
  const isClaude = (r: string) => fromClaude.some((k) => under(r, k));
  // Fino al punto fisso (review PR #225, I2): gli elementi dei «per ogni» su un
  // elenco di Claude (un ciclo nel ciclo segue la catena), e i dati di un passo
  // che ci SCRIVE un testo di Claude — «crea task» con un titolo di Claude, una
  // domanda con un'opzione di Claude: per essere conservativi, TUTTI i suoi
  // dati sono di Claude. Una SCELTA di Claude (chi decide, la task, l'incaricato,
  // il padre, il traguardo di «trova task») no: i dati restano scritti da
  // persone o dal database, ma non fidati, e il testo che li cita chiede
  // l'approvazione (la tinta, `untrusted_target`).
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of context) {
      let root: string | null = null;
      if (s.kind === "forEach" && !blank(s.as) && isClaude(s.list)) root = s.as;
      // Review della #227, D1: una task scritta prima con un testo di Claude
      // può essere quella che «trova task» ritrova nel database. Conservativo:
      // allora le uscite del «trova task» sono di Claude.
      else if (s.kind === "findTask" && !blank(s.as) && context.some((w) => taskTexts(w).some(isClaude))) root = s.as.trim();
      else {
        const p = passThrough(s);
        if (p && p.texts.some(isClaude)) root = p.root;
      }
      if (root !== null && !fromClaude.includes(root)) {
        fromClaude.push(root);
        changed = true;
      }
    }
  }
  const refs = [step.title, step.decision, step.context, step.consequences].flatMap(templateRefs);
  if (step.decidedBy && "personRef" in step.decidedBy) refs.push(step.decidedBy.personRef);
  // `decisione.*` vale la risposta dell'ultimo «chiedi»: è di Claude solo se lo
  // è un testo di quelli; le altre radici (anche quelle ricavate da una
  // risposta di prima) restano quelle del punto fisso.
  const lastIsClaude = lastAsks.some((a) => passThrough(a)?.texts.some(isClaude));
  const citesClaude = (r: string) =>
    under(r, "decisione") ? lastIsClaude : fromClaude.some((k) => k !== "decisione" && under(r, k));
  if (refs.some(citesClaude))
    add(path, "claude_in_decision", "Il registro decisioni non riporta dati scritti da Claude: usa i dati del flusso.");
}

/** Il nome dei dati di un passo (`as`): come la variabile di un «per ogni», niente «.» o «/». */
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Le radici dei dati che portano gli inizi e le attese (`task`, `traguardo`, `richiesta`, `email`…): un nome non le copre. */
function startRootsOf(flow: AutomationFlow, sources: AutomationSource[]): Set<string> {
  const keys = [
    ...Object.values(STUBWISE_TRIGGER_FIELDS).flat(),
    ...START_FIELDS,
    ...WAIT_REPLY_FIELDS,
    ...triggerFields(flow, sources),
  ].map((f) => f.key.split(".")[0]!);
  return new Set([...keys, ...RESERVED, "decisione", "cartella"]);
}

/**
 * Due passi si escludono se stanno nei due rami di una stessa condizione (o in
 * due uscite diverse di uno stesso passo di Claude): non girano mai insieme, e
 * possono dare lo stesso nome ai loro dati (review B7).
 */
function exclusive(a: string, b: string): boolean {
  const x = a.split("/");
  const y = b.split("/");
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  if (i === 0 || i >= x.length || i >= y.length) return false;
  const branch = (seg: string) => !/^\d+$/.test(seg) && !/^(forEach|repeat)\[\d+\]$/.test(seg) && seg !== "onLimit";
  return branch(x[i]!) && branch(y[i]!);
}

/** Il nome dei dati di un passo (review B7): forma, non una radice dell'inizio, non un «per ogni», non di Claude, unico. */
function checkStepName(
  name: string,
  path: string,
  seen: { startRoots: Set<string>; loopNames: string[]; claudeKeys: string[]; taskNames: { name: string; path: string }[] },
  add: Add,
): void {
  if (!NAME_RE.test(name)) return add(path, "bad_name", "Il nome può avere solo lettere, cifre e «_», e non comincia con una cifra.");
  if (seen.startRoots.has(name)) return add(path, "bad_name", `«${name}» è già un dato dell'inizio: scegli un altro nome.`);
  if (seen.loopNames.includes(name)) return add(path, "bad_name", `«${name}» è l'elemento di un «Per ogni»: scegli un altro nome.`);
  if (seen.claudeKeys.some((k) => k === name || k.startsWith(`${name}.`)))
    return add(path, "bad_name", `«${name}» è già un campo di un passo di Claude: scegli un altro nome.`);
  if (seen.taskNames.some((t) => t.name === name && t.path !== path && !exclusive(t.path, path)))
    add(path, "bad_name", `Un altro passo usa già il nome «${name}».`);
}

/** Una chiave che deve esserci in questo punto, del tipo giusto. */
function checkKey(key: string, scope: Scope, path: string, add: Add, type?: FieldType): void {
  const f = scope.fields.get(key);
  if (!f) add(path, "unknown_ref", `Il dato «${key}» non è disponibile in questo punto.`);
  else if (type && f.type !== type) add(path, "type_mismatch", `«${f.label}» non è ${type === "date" ? "una data" : "del tipo giusto"}.`);
}

/** Sviluppo prodotti, fetta 4.1 (D2, D5, D6, D8): i campi del «crea task» ricco. */
function checkRichTask(step: Extract<Step, { kind: "createTask" }>, scope: Scope, path: string, ctx: ValidateContext, add: Add): void {
  // D4: un tipo o un campo non più vivi si dicono (il costruttore li mostra «non più disponibili»).
  if (step.taskTypeId && ctx.taskTypeFields) {
    const live = ctx.taskTypeFields(step.taskTypeId);
    if (live === null) add(path, "unknown_ref", "Il tipo di task del passo non c'è più.");
    else
      for (const f of step.fields ?? [])
        if (!blank(f.key) && !live.includes(f.key)) add(path, "unknown_ref", `Il campo «${f.key}» non c'è più nel tipo di task.`);
  }
  for (const key of [step.parentKey, step.milestoneKey, step.clientKey, ...(step.blockedByKeys ?? [])]) {
    if (key !== null && key !== undefined) {
      if (blank(key)) add(path, "incomplete", "Manca il dato di un riferimento.");
      else checkKey(key, scope, path, add);
    }
  }
  for (const rule of [step.startDate, step.dueDate]) {
    if (!rule) continue;
    if (!Number.isInteger(rule.days)) add(path, "incomplete", "I giorni di una data devono essere un numero intero.");
    if (rule.from !== "now") checkKey(rule.from, scope, path, add, "date");
  }
  for (const f of step.fields ?? []) {
    if (blank(f.key)) add(path, "incomplete", "Un valore iniziale non ha il campo.");
    if ("value" in f) checkRefs(f.value, scope, path, add);
    else if ("personRef" in f.person) checkPersonRef(f.person.personRef, scope, path, add);
  }
  const projectBound = !blank(step.taskTypeId ?? "") || !blank(step.clientId ?? "") || (step.fields?.length ?? 0) > 0;
  if (projectBound && (ctx.projectId === null || step.project.mode !== "own"))
    add(path, "project_only", "Tipo, azienda fissa e valori dei campi valgono solo nel progetto dell'automazione.");
  if ((step.fields?.length ?? 0) > 0 && blank(step.taskTypeId ?? ""))
    add(path, "incomplete", "I valori dei campi vogliono un tipo di task.");
}

const ORDERED: FieldType[] = ["number", "date"];
const TEXTUAL: FieldType[] = ["text", "email", "person", "list"];

/** Un confronto alla volta: al primo problema si ferma, così ogni foglia dà al più un errore. */
function checkCondition(cond: Condition, scope: Scope, path: string, add: Add): void {
  cond.all?.forEach((c) => checkCondition(c, scope, path, add));
  cond.any?.forEach((c) => checkCondition(c, scope, path, add));
  const leaf = cond.left !== undefined || cond.op !== undefined || cond.right !== undefined;
  if (!leaf) {
    if (cond.all === undefined && cond.any === undefined)
      add(path, "incomplete", "La condizione è vuota.");
    return;
  }
  const unary = cond.op === "empty" || cond.op === "not_empty";
  if (!cond.left || !cond.op || (!unary && !cond.right)) {
    add(path, "incomplete", "Il confronto è a metà.");
    return;
  }
  const typeOf = (o: Condition["left"]): FieldType | "value" | null => {
    if (!o) return null;
    if ("value" in o) return "value";
    return scope.fields.get(o.ref)?.type ?? null;
  };
  for (const o of [cond.left, unary ? undefined : cond.right]) {
    if (o && "ref" in o && !scope.fields.has(o.ref)) {
      add(path, "unknown_ref", `Il dato «${o.ref}» non è disponibile in questo punto.`);
      return;
    }
  }
  if (unary) return;
  const left = typeOf(cond.left);
  const right = cond.right!;
  const mismatch = (msg: string) => add(path, "type_mismatch", msg);
  if (left === "value" || left === null) return;
  const label = (scope.fields.get((cond.left as { ref: string }).ref) as DataField).label;
  if (cond.op === "gt" || cond.op === "lt") {
    if (!ORDERED.includes(left)) return mismatch(`«${label}» non è un numero né una data.`);
    if ("value" in right) {
      const ok =
        left === "number" ? typeof right.value === "number" : typeof right.value === "string";
      if (!ok) return mismatch(`Il valore non è ${left === "number" ? "un numero" : "una data"}.`);
    }
    return;
  }
  if (cond.op === "contains") {
    if (!TEXTUAL.includes(left)) mismatch(`«${label}» non è un testo né un elenco.`);
    return;
  }
  // is / is_not
  if (left === "boolean" && "value" in right && typeof right.value !== "boolean") {
    return mismatch(`«${label}» è sì/no: confrontalo con vero o falso.`);
  }
  if (left !== "boolean" && "value" in right && typeof right.value === "boolean") {
    return mismatch(`«${label}» non è sì/no.`);
  }
  if ("ref" in right) {
    const r = typeOf(right);
    if (r !== null && r !== "value" && (r === "boolean") !== (left === "boolean")) {
      mismatch("I due dati sono di tipo diverso.");
    }
  }
}
