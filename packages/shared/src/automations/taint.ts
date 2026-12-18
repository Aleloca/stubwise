import { passThrough, reachingSteps, triggerFields, visitSteps } from "./fields.js";
import { STUBWISE_TRIGGER_FIELDS, WAIT_REPLY_FIELDS } from "./triggerFields.js";
import type { AutomationFlow, AutomationSource, Condition, Step } from "./types.js";

// I campi «tinti» (area 7, F3, F3-1 = a *(M)*): ciò che arriva da fuori lo
// scrive chiunque — un'email arrivata (F2-1: anche quelle che la Posta tiene
// fuori), la risposta di un cliente, l'evento di una sorgente esterna. Un
// passo di Claude che ne legge uno ha i suoi campi tinti, e la tinta passa a
// chi li legge dopo. Un passo che usa un campo tinto per scegliere A CHI o
// DOVE va l'effetto (il destinatario di un'email, la persona di un avviso o
// di una task, il cliente da cui si ricava il progetto) chiede SEMPRE
// l'approvazione: la regola delle classi («un'azione che tocca altri non è
// mai A»). Il costruttore la forza (`forceApprovalForUntrusted`) e
// `validateFlow` la ricontrolla (`untrusted_target`).

const keysOf = (fields: readonly { key: string }[]) => fields.map((f) => f.key);

/**
 * Review F4: `eventUntrusted` — l'evento di QUESTA esecuzione viene da fuori
 * per intero, qualunque sia l'inizio del flusso: è la figlia di «avvia
 * un'altra» quando la madre partiva da una sorgente, da un'email o da una
 * richiesta dal supporto (riceve il suo evento). Allora ogni campo
 * dell'inizio è un ingresso da fuori. Lo decide l'esecuzione (la colonna
 * `automation_runs.event_untrusted`), non il flusso.
 */
export interface TaintOptions {
  eventUntrusted?: boolean;
}

/**
 * L'inizio del flusso porta dati di fuori? (sorgente, email in arrivo, una
 * richiesta che può venire dal supporto salvo il filtro che la esclude). Lo
 * eredita la figlia di «avvia un'altra» (`eventUntrusted`).
 */
export function eventIsUntrusted(flow: AutomationFlow): boolean {
  const t = flow.trigger;
  if (t.kind === "source") return true;
  if (t.kind !== "stubwise") return false;
  if (t.event === "mail_received") return true;
  return (t.event === "request_created" || t.event === "request_converted") && !excludesSupport(t.filter);
}

/** I campi che arrivano da fuori, prima di ogni passo di Claude. */
function untrustedBase(flow: AutomationFlow, sources: AutomationSource[], opts: TaintOptions = {}): Set<string> {
  const base = new Set<string>(keysOf(WAIT_REPLY_FIELDS));
  if (opts.eventUntrusted) for (const k of keysOf(triggerFields(flow, sources))) base.add(k);
  const t = flow.trigger;
  if (t.kind === "stubwise" && t.event === "mail_received")
    for (const k of keysOf(STUBWISE_TRIGGER_FIELDS.mail_received)) base.add(k);
  // Review F3, I4 *(O, 46)*: una richiesta può venire dal widget di supporto
  // (`richiesta.dal_supporto`): allora titolo e descrizione li ha scritti un
  // cliente. La tinta si calcola sul flusso, prima dell'evento: è tinta salvo
  // un filtro dell'inizio che escluda le richieste dal supporto.
  if (t.kind === "stubwise" && (t.event === "request_created" || t.event === "request_converted") && !excludesSupport(t.filter))
    for (const k of ["richiesta.titolo", "richiesta.descrizione"]) base.add(k);
  if (t.kind === "source")
    for (const k of keysOf(sources.find((s) => s.id === t.sourceId)?.fields ?? [])) base.add(k);
  return base;
}

/** Il filtro dell'inizio esclude le richieste dal supporto (`richiesta.dal_supporto` è falso, in un «tutte»)? */
function excludesSupport(filter: Condition | undefined): boolean {
  if (!filter) return false;
  const leaf = (c: Condition) =>
    c.left !== undefined && "ref" in c.left && c.left.ref === "richiesta.dal_supporto" &&
    ((c.op === "is" && c.right !== undefined && "value" in c.right && c.right.value === false) ||
      (c.op === "is_not" && c.right !== undefined && "value" in c.right && c.right.value === true));
  return leaf(filter) || (filter.all ?? []).some(excludesSupport);
}

/** Una chiave è tinta se lo è lei o un suo prefisso (`cliente` → `cliente.email`). */
const isTainted = (keys: ReadonlySet<string>, key: string) =>
  keys.has(key) || [...keys].some((k) => key.startsWith(`${k}.`));

/** Tutti i campi tinti del flusso: gli ingressi da fuori e ciò che ne ricavano Claude e i «per ogni». */
export function taintedKeys(flow: AutomationFlow, sources: AutomationSource[], opts: TaintOptions = {}): Set<string> {
  return taint(flow, sources, opts).all;
}

/**
 * `all`: gli ingressi da fuori più ciò che ne ricava Claude; `derived`: solo
 * ciò che ne ricava Claude (i suoi campi, e gli elementi di un «per ogni» su
 * un suo elenco). F3-1 riguarda i campi di CLAUDE: rispondere al mittente o
 * scrivere al cliente di un evento è un dato dell'evento, già della F2.
 */
function taint(flow: AutomationFlow, sources: AutomationSource[], opts: TaintOptions = {}) {
  const keys = untrustedBase(flow, sources, opts);
  const derived = new Set<string>();
  // Fino al punto fisso: un passo di Claude può leggere ciò che un altro ricava.
  for (let changed = true; changed; ) {
    changed = false;
    visitSteps(flow.steps, (step) => {
      if (step.kind === "claude" && step.inputs.some((k) => isTainted(keys, k))) {
        for (const k of keysOf(step.fields))
          if (!derived.has(k)) {
            keys.add(k);
            derived.add(k);
            changed = true;
          }
      }
      if (step.kind === "forEach" && isTainted(derived, step.list) && !derived.has(step.as)) {
        keys.add(step.as);
        derived.add(step.as);
        changed = true;
      }
      // Review F3, M6: su un elenco GREZZO non fidato l'elemento è tinto (per chi
      // legge: R-J16, `reasonHidden`), ma non è deciso da Claude (F3-1 non scatta).
      if (step.kind === "forEach" && isTainted(keys, step.list) && !keys.has(step.as)) {
        keys.add(step.as);
        changed = true;
      }
      // Review PR #225, I1–I2: i dati di un passo che ne legge uno non fidato
      // (una task creata con un titolo dall'email, la risposta a una domanda con
      // un'opzione non fidata, la task trovata in un traguardo non fidato) sono
      // non fidati: un testo del registro che li cita chiede l'approvazione.
      // La task trovata in un traguardo scelto da Claude è scelta da Claude
      // (F3-1): aggiornarla chiede l'approvazione.
      const through = passThrough(step);
      if (through && through.refs.some((k) => isTainted(keys, k)) && !keys.has(through.root)) {
        keys.add(through.root);
        changed = true;
      }
      if (step.kind === "findTask" && through && isTainted(derived, step.milestoneKey ?? "") && !derived.has(through.root)) {
        derived.add(through.root);
        keys.add(through.root);
        changed = true;
      }
    });
  }
  return { all: keys, derived };
}

/**
 * Ritocco dopo la #225: i dati che una SCELTA di Claude (chi decide, la task,
 * l'incaricato, il padre, il traguardo di «trova task»), anche da dati fidati,
 * rende non fidati per i testi del registro e delle domande. Non scrive dati
 * di Claude (`claude_in_decision` guarda solo i testi), ma citarli chiede
 * l'approvazione. Un insieme a sé, non in `all`: non viene da fuori e non
 * nasconde niente a chi guarda una run. Si calcola sui soli passi che girano
 * PRIMA del passo al percorso `path` (review della #227: `reachingSteps`, e
 * per `decisione` l'ultimo «chiedi»).
 */
function pickedBefore(flow: AutomationFlow, path: string): Set<string> {
  const { steps: context, lastAsks } = reachingSteps(flow.steps, path);
  const claude = new Set<string>();
  const picked = new Set<string>();
  for (const s of context) if (s.kind === "claude") for (const k of keysOf(s.fields)) claude.add(k);
  // Verifica della #227 (decisione dell'orchestratrice): le uscite di «trova
  // task» sono SEMPRE non fidate. La task trovata può portare un testo scritto
  // da Claude o da fuori in un'esecuzione precedente, o da un'altra
  // automazione: un'analisi del flusso non lo vede, l'approvazione di una
  // persona sì.
  for (const s of context) if (s.kind === "findTask" && s.as.trim() !== "") picked.add(s.as.trim());
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of context) {
      if (s.kind === "forEach" && isTainted(claude, s.list) && !claude.has(s.as)) {
        claude.add(s.as);
        changed = true;
      }
      const through = passThrough(s);
      if (!through) continue;
      if (!claude.has(through.root) && through.texts.some((k) => isTainted(claude, k))) {
        claude.add(through.root);
        changed = true;
      }
      if (!picked.has(through.root) && (through.picks.some((k) => isTainted(claude, k)) || through.refs.some((k) => isTainted(picked, k)))) {
        picked.add(through.root);
        changed = true;
      }
    }
  }
  // `decisione.*` citata dal passo vale la risposta dell'ultimo «chiedi»
  // (review della #227): è scelta da Claude solo se lo è in uno di quelli.
  const lastPicked = lastAsks.some((a) => {
    const t = passThrough(a);
    return !!t && (t.picks.some((k) => isTainted(claude, k)) || t.refs.some((k) => isTainted(picked, k)));
  });
  picked.delete("decisione");
  if (lastPicked) picked.add("decisione");
  return picked;
}

const TOKEN = /\{\{\s*([^}]+?)\s*\}\}/g;
const templateUses = (keys: ReadonlySet<string>, template: string) =>
  [...template.matchAll(TOKEN)].some((m) => isTainted(keys, m[1]!));
const refOf = (target: unknown): string | null =>
  target && typeof target === "object" && "personRef" in target
    ? String((target as { personRef: unknown }).personRef)
    : null;

/**
 * Il passo sceglie a chi o dove va l'effetto con un campo tinto? `keys` sono i
 * campi che ricava Claude (F3-1); `untrusted` tutti i campi non fidati, anche
 * grezzi: servono ai TESTI che finiscono nel registro decisioni o in una
 * domanda a una persona (review PR #225, I1, decisione del maintainer del 17
 * dic 2026: un dato non fidato ci entra solo con l'approvazione).
 */
function picksWithTainted(step: Step, keys: ReadonlySet<string>, untrusted: ReadonlySet<string>): boolean {
  const ref = (key: string | null) => key !== null && isTainted(keys, key);
  switch (step.kind) {
    case "sendEmail":
      return templateUses(keys, step.to);
    case "notify":
      return ref(refOf(step.who));
    case "createTask":
      return (
        ref(refOf(step.assignee)) ||
        (step.project.mode === "from_client" && ref(step.project.clientRef)) ||
        // Sviluppo prodotti, fetta 4.1 (review B2): padre, bloccanti, traguardo, azienda e le persone dei valori scelgono DOVE e A CHI.
        [step.parentKey, step.milestoneKey, step.clientKey, ...(step.blockedByKeys ?? [])].some((k) => ref(k ?? null)) ||
        (step.fields ?? []).some((f) => "person" in f && ref(refOf(f.person)))
      );
    case "createMilestone":
    case "createRequest":
      return step.project.mode === "from_client" && ref(step.project.clientRef);
    // Sviluppo prodotti, fetta 4.2: la task su cui si agisce, chi decide, chi ha deciso, l'incaricato.
    case "findTask":
      return ref(step.milestoneKey);
    // Sviluppo prodotti, fetta 5: il traguardo dove nasce la cartella.
    case "createDriveFolder":
      return ref(step.milestoneKey);
    case "askDecision":
      return ref(step.taskKey) || ref(refOf(step.who)) || [step.question, ...step.options].some((t) => templateUses(untrusted, t));
    case "recordDecision":
      return (
        ref(step.taskKey) ||
        ref(refOf(step.decidedBy)) ||
        [step.title, step.decision, step.context, step.consequences].some((t) => templateUses(untrusted, t))
      );
    case "updateTask":
      return ref(step.taskKey) || ref(refOf(step.assignee)) || (step.fields ?? []).some((f) => "person" in f && ref(refOf(f.person)));
    default:
      return false;
  }
}

/** I passi che scelgono a chi o dove con un campo tinto, col loro percorso. */
export function untrustedTargets(
  flow: AutomationFlow,
  sources: AutomationSource[],
  opts: TaintOptions = {},
): { stepId: string; path: string; approved: boolean }[] {
  const { derived: keys, all } = taint(flow, sources, opts);
  const out: { stepId: string; path: string; approved: boolean }[] = [];
  visitSteps(flow.steps, (step, path) => {
    const texts = step.kind === "askDecision" || step.kind === "recordDecision" ? new Set([...all, ...pickedBefore(flow, path)]) : all;
    if (picksWithTainted(step, keys, texts))
      out.push({
        stepId: step.id,
        path,
        approved: "approval" in step && step.approval.mode === "ask",
      });
  });
  return out;
}

/**
 * Il flusso con «chiede al proprietario» su ogni passo che sceglie con un
 * campo tinto e non chiedeva già; lo stesso oggetto se non c'è niente da
 * forzare (il costruttore non salva per niente).
 */
export function forceApprovalForUntrusted(
  flow: AutomationFlow,
  sources: AutomationSource[],
  opts: TaintOptions = {},
): AutomationFlow {
  const toForce = new Set(
    untrustedTargets(flow, sources, opts)
      .filter((t) => !t.approved)
      .map((t) => t.stepId),
  );
  if (toForce.size === 0) return flow;
  const fix = (steps: Step[]): Step[] =>
    steps.map((step) => {
      let s = step;
      if (toForce.has(s.id) && "approval" in s)
        s = { ...s, approval: { mode: "ask", who: { owner: true } } } as Step;
      return withChildren(s, fix);
    });
  return { ...flow, steps: fix(flow.steps) };
}

/** Lo stesso passo coi figli rifatti (rami, giri, ripetizioni). */
function withChildren(step: Step, fix: (steps: Step[]) => Step[]): Step {
  switch (step.kind) {
    case "condition":
      return { ...step, then: fix(step.then), else: fix(step.else) };
    case "forEach":
      return { ...step, steps: fix(step.steps) };
    case "repeatUntil":
      return { ...step, steps: fix(step.steps), onLimit: fix(step.onLimit) };
    case "claude":
      return {
        ...step,
        branches: Object.fromEntries(Object.entries(step.branches).map(([k, v]) => [k, fix(v)])),
      };
    default:
      return step;
  }
}
