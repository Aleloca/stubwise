import type { Approval, DateRule, FieldInit, PersonTarget, ProjectTarget, Step } from "./types.js";
import { lookup } from "./conditions.js";
import { ruleDate } from "./dateRules.js";
import type { EngineState, ResolvedTarget } from "./engine.js";

// I dati e i testi del motore: come si legge una chiave in un punto
// dell'esecuzione, come si compila un modello, cosa vede chi approva e cosa
// riceve l'esecutore. Puro, come il motore.

export type ActionStep = Extract<Step, { approval: Approval }>;
export type ApprovalWho = Extract<Approval, { mode: "ask" }>["who"];

/** Il valore di una chiave: la variabile di un `forEach` (dal più interno), le variabili, l'evento. */
export function resolve(st: EngineState, key: string): unknown {
  for (let k = st.stack.length - 1; k >= 0; k--) {
    const f = st.stack[k]!;
    if (f.t !== "forEach" || f.current < 0) continue;
    const item = f.items[f.current];
    if (key === f.as) return item;
    if (key.startsWith(`${f.as}.`)) {
      return item !== null && typeof item === "object"
        ? lookup(item as Record<string, unknown>, key.slice(f.as.length + 1))
        : undefined;
    }
  }
  if (Object.prototype.hasOwnProperty.call(st.vars, key)) return st.vars[key];
  return lookup(st.event, key);
}

/** Un valore come testo: elenchi separati da virgole, oggetti col loro nome. */
export function show(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(show).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return show(o.nome ?? o.titolo ?? o.name ?? "");
  }
  return String(v);
}

export const render = (st: EngineState, text: string) =>
  text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, key: string) => show(resolve(st, key)));

/**
 * Il dato Persona si legge UNA volta, qui: il valore è l'id della persona,
 * mai una seconda chiave. Una persona scelta e un ruolo passano così come
 * sono (il ruolo si risolve nel progetto del passo, dall'esecutore).
 */
export function resolvePerson<T extends PersonTarget | { departmentId: string } | { claude: true } | null>(
  st: EngineState,
  who: T,
): Exclude<T, { personRef: string }> | { personId: string } {
  if (who && "personRef" in who) return { personId: show(resolve(st, who.personRef)) };
  return who as Exclude<T, { personRef: string }>;
}

export const projectOf = (step: Step): ProjectTarget | null =>
  step.kind === "createTask" || step.kind === "createMilestone" || step.kind === "createRequest"
    ? step.project
    : null;

/** Una persona di un valore iniziale nell'anteprima: l'id, o il ruolo che la sceglierà. */
const personShown = (who: unknown): string => {
  const w = (who ?? {}) as { personId?: string; projectRole?: string; claude?: boolean };
  if (w.claude === true) return "Claude";
  return w.personId ?? (w.projectRole ? `ruolo:${w.projectRole}` : "");
};

/** L'anteprima (cosa vede chi approva, l'input della riga) e gli argomenti dell'effetto. */
export function describe(
  st: EngineState,
  step: ActionStep,
  target: ResolvedTarget | null,
  edited: Record<string, string> = {},
): { preview: Record<string, unknown>; args: Record<string, unknown> } {
  const progetto = target?.mode === "fixed" ? { progetto: target.projectId } : {};
  const pick = (key: string, value: string) => edited[key] ?? value;
  // Sviluppo prodotti, fetta 4.1 (D2, D5, D6): i dati citati per chiave si leggono UNA volta, qui.
  const idOf = (key: string | null | undefined) => (key ? show(resolve(st, key)).trim() || null : null);
  const anchor = (rule: DateRule | null | undefined) =>
    rule ? { anchor: rule.from === "now" ? st.now : (resolve(st, rule.from) ?? null), days: rule.days } : null;
  const fieldsOf = (inits: FieldInit[] | undefined) =>
    (inits ?? []).map((f) =>
      "person" in f ? { key: f.key, person: resolvePerson(st, f.person) } : { key: f.key, value: render(st, f.value) },
    );
  const valori = (fields: ReturnType<typeof fieldsOf>) =>
    fields.length > 0
      ? { valori: Object.fromEntries(fields.map((f) => [f.key, "person" in f ? personShown(f.person) : f.value])) }
      : {};
  switch (step.kind) {
    case "createTask": {
      const titolo = pick("titolo", render(st, step.title));
      const descrizione = pick("descrizione", render(st, step.description));
      const ms = step.milestoneRef ? (st.created[step.milestoneRef]?.at(-1) ?? null) : null;
      const start = anchor(step.startDate);
      const due = anchor(step.dueDate);
      const fields = fieldsOf(step.fields);
      const parentId = step.parentKey ? (idOf(step.parentKey) ?? "") : null;
      const blockedByIds = (step.blockedByKeys ?? []).map((k) => idOf(k) ?? "");
      const clientId = step.clientId ?? (step.clientKey ? (idOf(step.clientKey) ?? "") : null);
      // Review B2: chi approva vede anche tipo, padre, bloccanti, azienda, date e valori (per id: li nomina l'interfaccia).
      const rich = {
        ...(step.taskTypeId ? { tipo: step.taskTypeId } : {}),
        ...(parentId !== null ? { padre: parentId } : {}),
        ...(blockedByIds.length > 0 ? { bloccanti: blockedByIds } : {}),
        ...(clientId !== null ? { azienda: clientId } : {}),
        ...(start ? { inizio: ruleDate(start.anchor, start.days) ?? "" } : {}),
        // Con una regola sull'inizio e «giorni dopo», la scadenza conta dallo stesso orologio (review B3): si vede anche lei.
        ...(due
          ? { scadenza: ruleDate(due.anchor, due.days) ?? "" }
          : start && step.dueInDays !== null
            ? { scadenza: ruleDate(st.now, step.dueInDays) ?? "" }
            : {}),
        ...valori(fields),
      };
      return {
        // Fetta 4b: chi approva sa che Claude ci lavorerà.
        preview: { titolo, descrizione, ...progetto, ...rich, ...(step.assignee && "claude" in step.assignee ? { incaricato: "Claude" } : {}) },
        args: {
          title: titolo,
          description: descrizione,
          assignee: resolvePerson(st, step.assignee),
          dueInDays: step.dueInDays,
          milestoneCode: ms,
          taskTypeId: step.taskTypeId ?? null,
          parentId,
          milestoneId: step.milestoneKey ? (idOf(step.milestoneKey) ?? "") : null,
          blockedByIds,
          clientId,
          startDate: start,
          dueDate: due,
          fields,
        },
      };
    }
    case "createMilestone": {
      const nome = pick("nome", render(st, step.name));
      return { preview: { nome, ...progetto }, args: { name: nome, dueInDays: step.dueInDays } };
    }
    case "createRequest": {
      const titolo = pick("titolo", render(st, step.title));
      const descrizione = pick("descrizione", render(st, step.description));
      return {
        preview: { titolo, descrizione, ...progetto },
        args: { title: titolo, description: descrizione },
      };
    }
    case "sendEmail": {
      const to = pick("to", render(st, step.to));
      const subject = pick("subject", render(st, step.subject));
      const body = pick("body", render(st, step.body));
      const attachments = (step.attachRefs ?? []).map((r) => resolve(st, r));
      return {
        preview: {
          to,
          subject,
          body,
          ...(attachments.length ? { allegati: attachments.map(show) } : {}),
        },
        args: { to, subject, body, attachments },
      };
    }
    case "notify": {
      const who = resolvePerson(st, step.who);
      const testo = pick("testo", render(st, step.text));
      // Chi approva vede il ruolo per quello che è (la persona si sceglie al passo).
      const chi =
        "personId" in who
          ? { persona: who.personId }
          : "departmentId" in who
            ? { reparto: who.departmentId }
            : { ruolo: who.projectRole };
      return { preview: { ...chi, testo }, args: { who, text: testo } };
    }
    case "startAutomation":
      return {
        preview: { automazione: step.automationId },
        args: { automationId: step.automationId },
      };
    // Sviluppo prodotti, fetta 4.2: una chiave vuota resta "" e il passo fallisce `task_not_found` (D9).
    case "findTask": {
      const milestoneId = step.milestoneKey ? (idOf(step.milestoneKey) ?? "") : null;
      return {
        preview: {
          ...(milestoneId !== null ? { traguardo: milestoneId } : {}),
          ...(step.taskTypeId ? { tipo: step.taskTypeId } : {}),
          soloAperte: step.openOnly,
        },
        args: { milestoneId, taskTypeId: step.taskTypeId, openOnly: step.openOnly },
      };
    }
    // Sviluppo prodotti, fetta 5 (D3).
    case "createDriveFolder": {
      const milestoneId = idOf(step.milestoneKey) ?? "";
      return { preview: { traguardo: milestoneId }, args: { milestoneId } };
    }
    case "askDecision": {
      const taskId = idOf(step.taskKey) ?? "";
      const who = resolvePerson(st, step.who);
      const domanda = pick("domanda", render(st, step.question));
      const opzioni = step.options.map((o) => render(st, o));
      return {
        preview: { task: taskId, chi: personShown(who), domanda, ...(opzioni.length > 0 ? { opzioni } : {}) },
        args: { taskId, who, question: domanda, options: opzioni },
      };
    }
    case "recordDecision": {
      const titolo = pick("titolo", render(st, step.title));
      const decisione = pick("decisione", render(st, step.decision));
      const contesto = pick("contesto", render(st, step.context));
      const conseguenze = pick("conseguenze", render(st, step.consequences));
      const taskId = step.taskKey ? (idOf(step.taskKey) ?? "") : null;
      const decidedBy = step.decidedBy ? resolvePerson(st, step.decidedBy) : null;
      return {
        preview: {
          titolo,
          decisione,
          ...(contesto ? { contesto } : {}),
          ...(conseguenze ? { conseguenze } : {}),
          ...(taskId !== null ? { task: taskId } : {}),
          ...(decidedBy ? { haDeciso: personShown(decidedBy) } : {}),
        },
        args: { title: titolo, decision: decisione, context: contesto, consequences: conseguenze, taskId, decidedBy },
      };
    }
    case "updateTask": {
      const taskId = idOf(step.taskKey) ?? "";
      const assignee = step.assignee ? resolvePerson(st, step.assignee) : null;
      const start = anchor(step.startDate);
      const due = anchor(step.dueDate);
      const fields = fieldsOf(step.fields);
      return {
        preview: {
          task: taskId,
          ...(step.statusId ? { stato: step.statusId } : {}),
          ...(assignee ? { incaricato: personShown(assignee) } : {}),
          ...(start ? { inizio: ruleDate(start.anchor, start.days) ?? "" } : {}),
          ...(due ? { scadenza: ruleDate(due.anchor, due.days) ?? "" } : {}),
          ...valori(fields),
        },
        args: { taskId, statusId: step.statusId ?? null, assignee, startDate: start, dueDate: due, fields },
      };
    }
  }
}

/** La motivazione della riga «in attesa di approvazione». */
export const approverReason = (who: ApprovalWho): string =>
  "owner" in who
    ? "Chiede l'approvazione del proprietario."
    : "personId" in who
      ? "Chiede l'approvazione della persona indicata."
      : `Chiede l'approvazione del ruolo «${who.projectRole}» nel progetto.`;
