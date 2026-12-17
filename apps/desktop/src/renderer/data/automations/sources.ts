import { leavesOf, passesStartFilter, startFilterChecks } from "../../domain/automations/runRules";
export { leavesOf, passesStartFilter, startFilterChecks };
import { chainAllows as chainRule, scheduleDue as sharedScheduleDue } from "@stubwise/shared";
import {
  onAutomationSignal,
  state,
  visibleProjectIds,
  type AutomationSignal,
} from "../store";
import type {
  Automation,
  AutomationRun,
  AutomationTrigger,
  ProjectRequest,
  Task,
} from "../types";
import { ancestorsOf, currentOrigin } from "./effects";
import { awaitedDecisionOf, decisionInput, enqueue, publishedVersion, startRun } from "./runner";
import { runById, stepOfRun } from "./visibility";

// Da dove partono le esecuzioni (area 7): gli eventi di Stubwise, che le
// scritture di oggi segnalano (`signalAutomations`), le date e le
// ricorrenze valutate sull'«adesso» del prototipo. E dove arrivano gli
// eventi che un'attesa aspetta: la risposta del cliente nella Posta, la
// task chiusa. Le sorgenti esterne (finte) partono da
// `simulateSourceEvent` (writes.ts).
//
// - L'inizio «email in arrivo» legge SOLO le caselle del proprietario
//   (privacy della Posta: nessuna automazione legge la posta di altri).
// - Un'automazione generale parte solo per oggetti di progetti che il suo
//   proprietario vede; una di progetto solo per il suo progetto.
// - Un evento prodotto da un'esecuzione (una task creata da un passo) non
//   riavvia un'automazione già nella sua catena, e la catena si ferma a 3.

type StubwiseEvent = Extract<AutomationTrigger, { kind: "stubwise" }>["event"];

export interface Happening {
  event: StubwiseEvent;
  payload: Record<string, unknown>;
  /** Il progetto dell'oggetto; `null` per la posta. */
  projectId: string | null;
  /** Per la posta: le caselle che contengono il messaggio. */
  mailboxPersonIds?: string[];
}

const projectCode = (id: string) => state.projectsById.get(id)?.code ?? "";

/**
 * L'evento di una task, coi campi che ne leggono le automazioni: quello di
 * un segnale, e quello che la classe di Claude (area 10a) costruisce dagli
 * argomenti di un'azione prima di eseguirla.
 */
export function taskHappening(
  event: "task_created" | "task_closed",
  t: Pick<Task, "code" | "title" | "projectId" | "assigneeId" | "statusId"> &
    Partial<Pick<Task, "id" | "type" | "taskTypeId" | "milestoneId" | "clientId" | "startDate" | "dueDate">>,
): Happening {
  // Sviluppo prodotti, fetta 4.1 (D3): per id, col nome accanto; i valori confermati dei campi del tipo di adesso.
  const type = t.taskTypeId ? state.projectTaskTypes.find((x) => x.id === t.taskTypeId) : undefined;
  const milestone = t.milestoneId ? state.milestones.find((m) => m.id === t.milestoneId) : undefined;
  const company = t.clientId ? state.projectClients.find((c) => c.id === t.clientId) : undefined;
  return {
    event,
    projectId: t.projectId,
    payload: {
      task: {
        codice: t.code,
        titolo: t.title,
        progetto: projectCode(t.projectId),
        incaricato: t.assigneeId ?? "",
        stato: state.statusById.get(t.statusId)?.name ?? "",
        id: t.id ?? "",
        tipo: { id: type?.id ?? "", nome: type?.name ?? "" },
        traguardo: { id: milestone?.id ?? "", nome: milestone?.name ?? "" },
        azienda: { id: company?.id ?? "", nome: company?.name ?? "", ruoli: company ? [...company.roles] : [] },
        inizio: t.startDate ?? "",
        scadenza: t.dueDate ?? "",
        campi: t.id && t.type === "activity" && t.taskTypeId ? confirmedValues("task", t.id, t.projectId, t.taskTypeId) : {},
      },
    },
  };
}

/**
 * I valori CONFERMATI dei campi vivi dei gruppi vivi di una task (del suo tipo)
 * o di un traguardo, per chiave (come `automationEventFields` del server): una
 * tabella è l'elenco delle celle delle righe; mai le bozze.
 */
function confirmedValues(kind: "task" | "milestone", id: string, projectId: string, taskTypeId: string | null): Record<string, unknown> {
  const groups = new Set(
    state.customFieldGroups
      .filter((g) => g.projectId === projectId && g.archivedAt === null && (kind === "milestone" ? g.appliesTo === "milestone" : g.appliesTo === "task_type" && g.taskTypeId === taskTypeId))
      .map((g) => g.id),
  );
  const out: Record<string, unknown> = {};
  for (const f of state.customFields.filter((x) => groups.has(x.groupId) && x.archivedAt === null)) {
    const row = state.customFieldValues.find((r) => r.fieldId === f.id && (kind === "task" ? r.taskId === id : r.milestoneId === id));
    if (!row || row.value === null) continue;
    out[f.key] = f.type === "table" && Array.isArray(row.value) ? (row.value as { cells?: Record<string, unknown> }[]).map((r) => ({ ...(r.cells ?? {}) })) : structuredClone(row.value);
  }
  return out;
}

/** I dati di un traguardo che ne leggono le automazioni (raggiunto o creato, sviluppo prodotti, fetta 4.1). */
function milestonePayload(m: { id: string; name: string; projectId: string; dueDate: string | null }): Record<string, unknown> {
  return { traguardo: { nome: m.name, progetto: projectCode(m.projectId), id: m.id, data: m.dueDate ?? "", campi: confirmedValues("milestone", m.id, m.projectId, null) } };
}

/** I dati di una richiesta che ne leggono le automazioni (creata o convertita). */
function requestPayload(r: ProjectRequest): Record<string, unknown> {
  return {
    codice: r.code,
    titolo: r.title,
    descrizione: r.description,
    progetto: projectCode(r.projectId),
    richiedente: r.requesterIds[0] ?? "",
    urgenza: r.urgency,
    dal_supporto: r.origin?.kind === "support",
  };
}

/** Gli eventi di un segnale, coi dati che ne leggono le automazioni (anche gli esempi della prova). */
export function happenings(signal: AutomationSignal): Happening[] {
  switch (signal.kind) {
    case "task_created":
    case "task_closed": {
      const t = state.tasksById.get(signal.taskId);
      if (!t) return [];
      return [taskHappening(signal.kind, t)];
    }
    case "request_created": {
      const r = state.requests.find((x) => x.id === signal.requestId);
      if (!r) return [];
      return [{ event: "request_created", projectId: r.projectId, payload: { richiesta: requestPayload(r) } }];
    }
    case "request_converted": {
      // Q5 = a: i dati della richiesta e della task nata dalla conversione.
      const r = state.requests.find((x) => x.id === signal.requestId);
      const t = state.tasksById.get(signal.taskId);
      if (!r || !t) return [];
      return [
        {
          event: "request_converted",
          projectId: r.projectId,
          payload: {
            richiesta: requestPayload(r),
            ...taskHappening("task_created", t).payload,
          },
        },
      ];
    }
    case "milestone_reached":
    case "milestone_created": {
      const m = state.milestones.find((x) => x.id === signal.milestoneId);
      if (!m) return [];
      return [{ event: signal.kind, projectId: m.projectId, payload: milestonePayload(m) }];
    }
    case "mail_received":
      return signal.messageIds.flatMap((id) => {
        const m = state.mailMessages.find((x) => x.id === id);
        if (!m) return [];
        return [
          {
            event: "mail_received" as const,
            projectId: null,
            mailboxPersonIds: m.mailboxPersonIds,
            payload: { email: { mittente: m.from.email, oggetto: m.subject, testo: m.text } },
          },
        ];
      });
    // Sviluppo prodotti, fetta 4.2: la sveglia di una decisione non è un inizio.
    case "decision_closed":
      return [];
  }
}




/** L'automazione parte per questo evento? Proprietario, progetto, caselle, filtro. */
function startsOn(a: Automation, h: Happening): boolean {
  const t = publishedVersion(a)?.flow.trigger;
  if (a.status !== "active" || !a.ownerId || t?.kind !== "stubwise" || t.event !== h.event)
    return false;
  if (h.event === "mail_received") {
    if (!h.mailboxPersonIds?.includes(a.ownerId)) return false;
  } else {
    if (h.projectId === null || !visibleProjectIds(a.ownerId).has(h.projectId)) return false;
    if (a.projectId !== null && a.projectId !== h.projectId) return false;
  }
  return passesStartFilter(t, h.payload);
}

/**
 * Le automazioni attive che partirebbero per l'evento, adesso (`startsOn`):
 * la classe calcolata di Claude (area 10a) ne fa un motivo per chiedere.
 * In bozza o in pausa non partono, quindi non contano.
 */
export function automationsStartingOn(h: Happening): string[] {
  return state.automations.filter((a) => startsOn(a, h)).map((a) => a.id);
}

/** Un evento nato dentro un'esecuzione: niente cicli, catena di al massimo 3. */
function chainAllows(a: Automation, originRunId: string | null): boolean {
  const origin = originRunId ? runById(originRunId) : undefined;
  if (!origin) return true;
  // La regola è del motore condiviso (area 7, F1): la stessa del server.
  return chainRule(ancestorsOf(origin), a.id);
}

/** Le attese che l'evento sblocca: la risposta a un'email, una task chiusa. */
function wakeWaits(signal: AutomationSignal): void {
  for (const run of state.automationRuns) {
    if (run.status !== "waiting_event") continue;
    const step = stepOfRun(run);
    // Sviluppo prodotti, fetta 4.2 (D10): la sveglia della decisione (come il trigger della 0273).
    if (signal.kind === "decision_closed" && step?.kind === "askDecision") {
      wakeDecision(run, signal);
      continue;
    }
    if (step?.kind !== "wait") continue;
    const w = step.for;
    const made = (stepId: string, kind: string) =>
      run.log
        .filter((e) => e.stepId === stepId && e.outcome === "ok")
        .flatMap((e) => e.effects.filter((x) => x.kind === kind).map((x) => x.code));
    if (signal.kind === "mail_received" && "replyTo" in w) {
      const sent = made(w.replyTo, "email")
        .map((id) => state.mailMessages.find((m) => m.id === id))
        .filter((m) => m !== undefined);
      const reply = signal.messageIds
        .map((id) => state.mailMessages.find((m) => m.id === id))
        .find(
          (m) =>
            m &&
            m.from.personId === null &&
            sent.some(
              (s) =>
                s.threadId === m.threadId && m.mailboxPersonIds.includes(s.from.personId ?? ""),
            ),
        );
      if (reply) {
        void enqueue(run.id, {
          kind: "event",
          payload: { kind: "reply", to: w.replyTo, text: reply.text },
        });
      }
    }
    if (signal.kind === "task_closed" && "taskClosed" in w) {
      const code = state.tasksById.get(signal.taskId)?.code;
      if (code && made(w.taskClosed, "task").includes(code)) {
        void enqueue(run.id, {
          kind: "event",
          payload: { kind: "task_closed", taskStepId: w.taskClosed },
        });
      }
    }
  }
}

/**
 * L'esecuzione che aspetta QUESTA richiesta (l'ultima riga `waiting` del passo)
 * riceve l'input con i tre dati; risposta, ritiro o task sparita. Mentre è
 * sospesa l'input resta in coda e vale alla ripresa (come il server).
 */
function wakeDecision(run: AutomationRun, signal: Extract<AutomationSignal, { kind: "decision_closed" }>): void {
  if (awaitedDecisionOf(run) !== signal.decisionId) return;
  void enqueue(run.id, decisionInput(signal.decisionId, signal.request));
}

/** Gli inizi `stubwise` e le attese, agganciati alle scritture di oggi. */
onAutomationSignal((signal) => {
  // Letto subito: un segnale nato dentro un effetto appartiene a quell'esecuzione.
  const origin = currentOrigin();
  wakeWaits(signal);
  for (const h of happenings(signal)) {
    for (const a of state.automations) {
      if (startsOn(a, h) && chainAllows(a, origin))
        startRun(a, h.payload, { parentRunId: origin, origin: "stubwise" });
    }
  }
});

// --- date e ricorrenze --------------------------------------------------------------

/**
 * La regola del motore condiviso (`@stubwise/shared`, giornaliera,
 * settimanale e mensile), letta in UTC: l'orologio del prototipo. Il worker
 * la legge nel fuso Europe/Rome.
 */
export const scheduleDue = (rule: string, at: string): boolean => sharedScheduleDue(rule, at, "UTC");

/** Le automazioni con una data o una ricorrenza che cade adesso e non sono ancora partite oggi. */
export function dueSchedules(at: string): Automation[] {
  const today = at.slice(0, 10);
  return state.automations.filter((a) => {
    const t = publishedVersion(a)?.flow.trigger;
    if (a.status !== "active" || t?.kind !== "schedule" || !scheduleDue(t.rule, at)) return false;
    return !state.automationRuns.some(
      (r) =>
        r.automationId === a.id && r.origin === "schedule" && r.startedAt.slice(0, 10) === today,
    );
  });
}
