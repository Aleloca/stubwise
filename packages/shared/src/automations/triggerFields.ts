import type { AutomationTrigger, DataField, FieldType } from "./types.js";

// I dati che portano gli inizi interni (eventi di Stubwise, data, a mano) e
// quelli che un'attesa di risposta scrive: li usa `availableFields` (Task 2).
// Gli inizi da sorgente portano i `fields` della loro `AutomationSource`.

type StubwiseEvent = Extract<AutomationTrigger, { kind: "stubwise" }>["event"];

const TASK_FIELDS: DataField[] = [
  { key: "task.codice", label: "Codice della task", type: "text" },
  { key: "task.titolo", label: "Titolo della task", type: "text" },
  { key: "task.progetto", label: "Progetto", type: "text" },
  { key: "task.incaricato", label: "Incaricato", type: "person" },
  { key: "task.stato", label: "Stato", type: "text" },
  // Sviluppo prodotti, fetta 4.1 (D3): per id (un nome cambiato non rompe un filtro), col nome accanto.
  { key: "task.id", label: "Id della task", type: "text" },
  { key: "task.tipo.id", label: "Tipo di task", type: "text" },
  { key: "task.tipo.nome", label: "Nome del tipo", type: "text" },
  { key: "task.traguardo.id", label: "Traguardo", type: "text" },
  { key: "task.traguardo.nome", label: "Nome del traguardo", type: "text" },
  { key: "task.azienda.id", label: "Azienda", type: "text" },
  { key: "task.azienda.nome", label: "Nome dell'azienda", type: "text" },
  { key: "task.azienda.ruoli", label: "Ruoli dell'azienda", type: "list" },
  { key: "task.inizio", label: "Inizio", type: "date" },
  { key: "task.scadenza", label: "Scadenza", type: "date" },
];

const MILESTONE_FIELDS: DataField[] = [
  { key: "traguardo.nome", label: "Traguardo", type: "text" },
  { key: "traguardo.progetto", label: "Progetto", type: "text" },
  // Sviluppo prodotti, fetta 4.1 (D3).
  { key: "traguardo.id", label: "Id del traguardo", type: "text" },
  { key: "traguardo.data", label: "Data del traguardo", type: "date" },
];

const REQUEST_FIELDS: DataField[] = [
  { key: "richiesta.codice", label: "Codice della richiesta", type: "text" },
  { key: "richiesta.titolo", label: "Titolo della richiesta", type: "text" },
  { key: "richiesta.descrizione", label: "Descrizione", type: "text" },
  { key: "richiesta.progetto", label: "Progetto", type: "text" },
  { key: "richiesta.richiedente", label: "Richiedente", type: "person" },
  // Area 10b: «urgente e dal supporto» è una condizione su un dato, non un giudizio.
  // L'urgenza è `"low" | "medium" | "high"`: il menu dei tre valori è del costruttore.
  { key: "richiesta.urgenza", label: "Urgenza", type: "text" },
  { key: "richiesta.dal_supporto", label: "Dal supporto", type: "boolean" },
];

export const STUBWISE_TRIGGER_FIELDS: Record<StubwiseEvent, DataField[]> = {
  task_created: TASK_FIELDS,
  task_closed: TASK_FIELDS,
  request_created: REQUEST_FIELDS,
  // Q5 = a: la richiesta convertita e la task nata dalla conversione.
  request_converted: [...REQUEST_FIELDS, ...TASK_FIELDS],
  milestone_reached: MILESTONE_FIELDS,
  milestone_created: MILESTONE_FIELDS,
  mail_received: [
    { key: "email.mittente", label: "Mittente", type: "email" },
    { key: "email.oggetto", label: "Oggetto", type: "text" },
    { key: "email.testo", label: "Testo", type: "text" },
  ],
};

/** Gli inizi `schedule` e `manual`: solo la data dell'avvio. */
export const START_FIELDS: DataField[] = [
  { key: "avvio.data", label: "Data dell'avvio", type: "date" },
];

/**
 * Cosa scrive un `wait` con `replyTo` (R-J2), a ogni attesa, così una
 * verifica successiva non rilegge mai una risposta vecchia: con la risposta
 * `risposta.arrivata = true` e il suo testo; scaduto `maxDays`
 * `risposta.arrivata = false` e `risposta.testo = ""`. `risposta.arrivata` è
 * un booleano (R-J6): nelle condizioni si confronta con `is`/`is_not` e
 * `true`/`false`.
 */
export const WAIT_REPLY_FIELDS: DataField[] = [
  { key: "risposta.arrivata", label: "Risposta arrivata", type: "boolean" },
  { key: "risposta.testo", label: "Testo della risposta", type: "text" },
];

/**
 * I dati che scrive un «crea task» con un nome (`as`, sviluppo prodotti, fetta 4.1, D2), relativi
 * al nome: `<as>.id`, `<as>.codice`… Un passo rifatto li riscrive uguali.
 */
export const TASK_OUTPUT_FIELDS: DataField[] = [
  { key: "id", label: "Id della task", type: "text" },
  { key: "codice", label: "Codice della task", type: "text" },
  { key: "titolo", label: "Titolo della task", type: "text" },
  { key: "inizio", label: "Inizio", type: "date" },
  { key: "scadenza", label: "Scadenza", type: "date" },
  { key: "traguardo.id", label: "Traguardo", type: "text" },
];

/** Cosa scrive un «trova task» (sviluppo prodotti, fetta 4.2, D9), relativo al nome: anche `trovata`. */
/** Sviluppo prodotti, fetta 5 (S5): i dati che scrive «crea cartella Google». */
export const DRIVE_FOLDER_FIELDS: DataField[] = [
  { key: "cartella.url", label: "Link della cartella", type: "text" },
  { key: "cartella.nome", label: "Nome della cartella", type: "text" },
];

export const FIND_OUTPUT_FIELDS: DataField[] = [
  { key: "trovata", label: "Task trovata", type: "boolean" },
  ...TASK_OUTPUT_FIELDS,
];

/**
 * Cosa scrive un «chiedi una decisione» (sviluppo prodotti, fetta 4.2, D10) a
 * ogni attesa: con la risposta `decisione.arrivata = true`, il testo
 * dell'opzione (o quello libero) e chi ha risposto; ritirata (o la task
 * eliminata) `false` e i dati vuoti. Mai la decisione di prima.
 */
export const DECISION_FIELDS: DataField[] = [
  { key: "decisione.arrivata", label: "Decisione arrivata", type: "boolean" },
  { key: "decisione.risposta", label: "Risposta della decisione", type: "text" },
  { key: "decisione.da", label: "Chi ha deciso", type: "person" },
];

/** Un campo personalizzato come lo vedono le automazioni (Sviluppo prodotti, fetta 4.1, D3). */
export interface AutomationCustomField {
  key: string;
  label: string;
  /** Il tipo del campo (`CustomFieldType`): decide il tipo del dato. */
  type: string;
  /** Per una tabella: le colonne. */
  columns?: { key: string; label: string; type: string }[];
}

/** I campi personalizzati del progetto, per bersaglio: i gruppi dei tipi di task e quello dei traguardi. */
export interface AutomationCustomFields {
  task: AutomationCustomField[];
  milestone: AutomationCustomField[];
}

const DATA_TYPE: Record<string, FieldType> = {
  number: "number",
  currency: "number",
  date: "date",
  boolean: "boolean",
  person: "person",
  multi_choice: "list",
  table: "list",
};

/** Il dato di un campo personalizzato: scelta e azienda sono l'id (text), una tabella un elenco con le colonne. */
export function customFieldData(prefix: string, f: AutomationCustomField): DataField {
  const type = DATA_TYPE[f.type] ?? "text";
  return {
    key: `${prefix}.campi.${f.key}`,
    label: f.label,
    type,
    ...(type === "list" ? { of: (f.columns ?? []).map((c) => ({ key: c.key, label: c.label, type: DATA_TYPE[c.type] ?? "text" })) } : {}),
  };
}

/** I campi personalizzati che porta l'inizio di un evento di Stubwise (task o traguardo). */
export function customTriggerFields(event: StubwiseEvent, custom: AutomationCustomFields | undefined): DataField[] {
  if (!custom) return [];
  const prefix = event.startsWith("milestone_") ? "traguardo" : TASK_EVENTS.has(event) ? "task" : null;
  if (!prefix) return [];
  const list = prefix === "task" ? custom.task : custom.milestone;
  const seen = new Set<string>();
  return list.filter((f) => !seen.has(f.key) && seen.add(f.key)).map((f) => customFieldData(prefix, f));
}

const TASK_EVENTS = new Set<StubwiseEvent>(["task_created", "task_closed", "request_converted"]);
