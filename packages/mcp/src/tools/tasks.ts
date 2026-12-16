import { addWeeks, currentIsoWeek, isIsoWeek, mondayToIsoWeek } from "./weeks.js";
import { z } from "zod";
import type { DepartmentItem, ProjectStatusItem, TaskItem } from "../client.js";
import { CLAUDE_ASSIGNED_LINE, resolveAssignee } from "./assignee.js";
import { errorResult, resolveProject, runTool, textResult } from "./shared.js";
import type { ToolDef, ToolResult } from "./types.js";

// Lotto 7, voce 4: l'MCP impara il vocabolario della nuova app — gli STATI
// per progetto (nome e famiglia), i REPARTI, le TAGLIE, i codici `<PRJ>-<n>`
// e `<PRJ>-R<n>` — e i filtri di `GET /api/tasks`. Solo lettura: gli stessi
// permessi del token, il server filtra. (La «Home» resta fuori, accettato:
// `my_requests` e `list_proposals` ne coprono la parte che serve qui.)

const SIZES = ["XS", "S", "M", "L", "XL"] as const;
const FAMILIES = ["todo", "active", "closed"] as const;

const list = z.union([z.array(z.string()), z.string()]).optional();
/** Accetta un array o una stringa separata da virgole. */
function names(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return raw.map((x) => String(x).trim()).filter((x) => x.length > 0);
}
const norm = (s: string) => s.trim().toLocaleLowerCase();

/** Risolve dei nomi in id (senza maiuscole); i nomi sconosciuti tornano a parte, per un errore che elenca i validi. */
function resolveNames<T extends { id: string; name: string }>(wanted: string[], all: readonly T[]): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const w of wanted) {
    const hit = all.find((x) => norm(x.name) === norm(w));
    if (hit) ids.push(hit.id);
    else unknown.push(w);
  }
  return { ids, unknown };
}

/**
 * Clienti o tipi di task per nome o id, archiviati compresi (si filtra anche
 * per uno di prima); `none` passa così. Un nome può valere PIÙ voci (una
 * archiviata e una viva: il nome torna libero): si prendono tutte, e la
 * risposta lo dice (review della #193).
 */
function resolveLabelled(
  wanted: string[],
  all: readonly { id: string; name: string; archivedAt: string | null }[],
  plural: string,
  /** Il genere delle parole della nota: «aziende» è femminile (Sviluppo prodotti, fetta 3). */
  feminine = false,
): { ids: string[]; unknown: string[]; notes: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  const notes: string[] = [];
  for (const w of wanted) {
    if (norm(w) === "none") {
      ids.push("none");
      continue;
    }
    const byId = all.find((x) => x.id === w.trim());
    const hits = byId ? [byId] : all.filter((x) => norm(x.name) === norm(w));
    if (hits.length === 0) unknown.push(w);
    for (const h of hits) if (!ids.includes(h.id)) ids.push(h.id);
    if (hits.length > 1) {
      const archived = hits.filter((h) => h.archivedAt !== null).length;
      const [one, many, all3] = feminine ? ["a", "e", "le prendo tutte"] : ["o", "i", "li prendo tutti"];
      notes.push(`«${w}» corrisponde a ${hits.length} ${plural}${archived > 0 ? `, di cui ${archived} archiviat${archived === 1 ? one : many}` : ""}: ${all3}.`);
    }
  }
  return { ids, unknown, notes };
}

/** I ruoli di un'azienda in parole (Sviluppo prodotti, fetta 3); un server di prima non li manda: solo clienti. */
const ROLE_WORDS: Record<string, string> = { client: "cliente", supplier: "fornitore", partner: "partner" };
const rolesText = (roles: readonly string[] | undefined) => (roles ?? ["client"]).map((r) => ROLE_WORDS[r] ?? r).join(", ");
/** I ruoli scritti da chi chiama, in italiano o coi codici; null se uno non esiste. */
function roleCodes(words: readonly string[]): ("client" | "supplier" | "partner")[] | null {
  const byWord: Record<string, "client" | "supplier" | "partner"> = { cliente: "client", client: "client", fornitore: "supplier", supplier: "supplier", partner: "partner" };
  const out = words.map((w) => byWord[norm(w)]);
  return out.every((r) => r !== undefined) ? [...new Set(out as ("client" | "supplier" | "partner")[])] : null;
}

function taskLine(t: TaskItem, statuses: Map<string, ProjectStatusItem>, departments: Map<string, DepartmentItem>): string {
  const st = statuses.get(t.statusId);
  const parts = [
    `stato: ${st ? `${st.name} (${st.family})` : "?"}`,
    `reparto: ${departments.get(t.departmentId)?.name ?? "?"}`,
    `taglia: ${t.size ?? "—"}`,
    `priorità: ${t.priority}`,
    ...(t.client ? [`azienda: ${t.client.name} (${rolesText(t.client.roles)})${t.client.archived ? " (archiviata)" : ""}`] : []),
    ...(t.taskType ? [`tipo: ${t.taskType.name}${t.taskType.archived ? " (archiviato)" : ""}`] : []),
  ];
  return `- ${t.code} ${t.title} [${parts.join(", ")}] (id: ${t.id})`;
}

// --- list_task_fields -----------------------------------------------------------

const listTaskFields: ToolDef = {
  name: "list_task_fields",
  description:
    "Il vocabolario delle task di un progetto: gli stati (nome e famiglia todo/active/closed, nell'ordine del progetto), i reparti, le taglie, le aziende (clienti, fornitori, partner) e i tipi di task del progetto (quelli attivi). Serve per filtrare con list_tasks e cambiare con update_task usando i nomi giusti.",
  inputSchema: { project: z.string().optional().describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente.") },
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;
      const [statuses, departments, clients, taskTypes] = await Promise.all([
        ctx.client.listProjectStatuses(resolved.project.id),
        ctx.client.listDepartments(),
        // Un server senza la rotta dei clienti (npm esce prima del deploy, o un
        // self-hosted vecchio) non fa fallire il tool: la sezione dice che non c'è (review della #193).
        ctx.client.listProjectClients(resolved.project.id).catch(() => null),
        // Lo stesso per i tipi di task (Sviluppo prodotti, fetta 1a).
        ctx.client.listProjectTaskTypes(resolved.project.id).catch(() => null),
      ]);
      const st = [...statuses].sort((a, b) => a.position - b.position).map((s) => `- ${s.name} (${s.family})`);
      const dep = departments.map((d) => `- ${d.name}${d.isDefault ? " (predefinito)" : ""}`);
      const cl = clients === null ? null : clients.filter((c) => c.archivedAt === null).map((c) => `- ${c.name} (${rolesText(c.roles)}; id: ${c.id})`);
      const tt = taskTypes === null ? null : taskTypes.filter((x) => x.archivedAt === null).map((x) => `- ${x.name} (id: ${x.id})`);
      return textResult(
        `Stati di '${resolved.project.slug}':\n${st.join("\n") || "- nessuno"}\n\nReparti:\n${dep.join("\n") || "- nessuno"}\n\nTaglie: ${SIZES.join(", ")} (o «none» per le task senza taglia).\n\n${cl === null ? "Aziende: non disponibili su questo server." : `Aziende (cliente, fornitore, partner):\n${cl.join("\n") || "- nessuna"}`}\n\n${tt === null ? "Tipi di task: non disponibili su questo server." : `Tipi di task (sottotipi dell'attività; «none» per le attività senza tipo):\n${tt.join("\n") || "- nessuno"}`}`,
      );
    }),
};

// --- list_tasks -------------------------------------------------------------------

const listTasks: ToolDef = {
  name: "list_tasks",
  description:
    "Elenca le task di un progetto con codice (es. ACQ-12), stato del progetto, reparto, taglia, azienda (coi ruoli) e tipo di task. Filtri opzionali: stati per NOME (quelli del progetto, vedi list_task_fields), famiglie (todo, active, closed), reparti per nome, taglie (XS, S, M, L, XL, none), aziende per nome o id ('none' = senza azienda), ruoli dell'azienda (cliente, fornitore, partner), tipi di task per nome o id ('none' = attività senza tipo; insieme a un filtro per tipo base vale in OR), assegnatario ('me' o 'none'), testo, ferme. Oltre 2000 task la lista è troncata e lo dice.",
  inputSchema: {
    project: z.string().optional().describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
    statuses: list.describe("Stati del progetto per nome (array o CSV), es. «In review»."),
    families: list.describe("Famiglie di stato: todo, active, closed."),
    departments: list.describe("Reparti per nome (array o CSV)."),
    sizes: list.describe("Taglie: XS, S, M, L, XL, none."),
    clients: list.describe("Aziende del progetto per nome o id (array o CSV); 'none' per le task senza azienda."),
    companyRoles: list.describe("Ruoli dell'azienda della task: cliente, fornitore, partner (array o CSV); basta uno."),
    taskTypes: list.describe("Tipi di task del progetto per nome o id (array o CSV); 'none' per le attività senza tipo di progetto (non i bug né le feature)."),
    assignee: z.enum(["me", "none"]).optional().describe("'me' per le proprie, 'none' per quelle senza assegnatario."),
    text: z.string().max(500).optional().describe("Ricerca nel titolo e nella descrizione."),
    stalled: z.boolean().optional().describe("true: solo le ferme; false: solo quelle non ferme."),
  },
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;
      const wantedClients = names(args.clients);
      const wantedTypes = names(args.taskTypes);
      const [statuses, departments, clients, taskTypes] = await Promise.all([
        ctx.client.listProjectStatuses(resolved.project.id),
        ctx.client.listDepartments(),
        wantedClients.length > 0 ? ctx.client.listProjectClients(resolved.project.id) : Promise.resolve([]),
        wantedTypes.length > 0 ? ctx.client.listProjectTaskTypes(resolved.project.id) : Promise.resolve([]),
      ]);
      const cl = resolveLabelled(wantedClients, clients, "aziende", true);
      const clientIds = cl.ids;
      const tt = resolveLabelled(wantedTypes, taskTypes, "tipi di task");
      const clientNotes = [...cl.notes, ...tt.notes];
      const st = resolveNames(names(args.statuses), statuses);
      const dep = resolveNames(names(args.departments), departments);
      const families = names(args.families).map(norm);
      const roles = roleCodes(names(args.companyRoles));
      const sizes = names(args.sizes).map((s) => (norm(s) === "none" ? "none" : s.trim().toUpperCase()));
      const badFamilies = families.filter((f) => !(FAMILIES as readonly string[]).includes(f));
      const badSizes = sizes.filter((s) => s !== "none" && !(SIZES as readonly string[]).includes(s));
      const problems = [
        st.unknown.length > 0 ? `stati sconosciuti: ${st.unknown.join(", ")} (validi: ${statuses.map((s) => s.name).join(", ")})` : null,
        dep.unknown.length > 0 ? `reparti sconosciuti: ${dep.unknown.join(", ")} (validi: ${departments.map((d) => d.name).join(", ")})` : null,
        badFamilies.length > 0 ? `famiglie sconosciute: ${badFamilies.join(", ")} (valide: ${FAMILIES.join(", ")})` : null,
        badSizes.length > 0 ? `taglie sconosciute: ${badSizes.join(", ")} (valide: ${SIZES.join(", ")}, none)` : null,
        roles === null ? `ruoli sconosciuti: ${names(args.companyRoles).join(", ")} (validi: cliente, fornitore, partner)` : null,
        cl.unknown.length > 0 ? `aziende sconosciute: ${cl.unknown.join(", ")} (valide: ${clients.map((c) => c.name).join(", ") || "nessuna"}, none)` : null,
        tt.unknown.length > 0 ? `tipi di task sconosciuti: ${tt.unknown.join(", ")} (validi: ${taskTypes.map((c) => c.name).join(", ") || "nessuno"}, none)` : null,
      ].filter((p): p is string => p !== null);
      if (problems.length > 0) return errorResult(`Filtri non validi per '${resolved.project.slug}': ${problems.join("; ")}.`);

      const page = await ctx.client.listTasks({
        projectIds: [resolved.project.id],
        ...(st.ids.length > 0 ? { statusIds: st.ids } : {}),
        ...(families.length > 0 ? { families: families as ("todo" | "active" | "closed")[] } : {}),
        ...(dep.ids.length > 0 ? { departmentIds: dep.ids } : {}),
        ...(sizes.length > 0 ? { sizes } : {}),
        ...(clientIds.length > 0 ? { clientIds } : {}),
        ...(roles && roles.length > 0 ? { clientRoles: roles } : {}),
        ...(tt.ids.length > 0 ? { taskTypeIds: tt.ids } : {}),
        ...(args.assignee ? { assigneeIds: [args.assignee as string] } : {}),
        ...(typeof args.text === "string" && args.text.length > 0 ? { text: args.text } : {}),
        ...(typeof args.stalled === "boolean" ? { stalled: args.stalled } : {}),
      });
      if (page.items.length === 0) return textResult(`${clientNotes.map((n) => `${n}\n`).join("")}Nessuna task per '${resolved.project.slug}' con questi filtri.`);
      const statusById = new Map(statuses.map((s) => [s.id, s]));
      const depById = new Map(departments.map((d) => [d.id, d]));
      const head = `Task di '${resolved.project.slug}' (${page.items.length}${page.truncated ? ", troncate: oltre il tetto del server; restringi i filtri" : ""}):`;
      const notes = clientNotes.length > 0 ? `${clientNotes.join("\n")}\n` : "";
      return textResult(`${notes}${head}\n${page.items.map((t) => taskLine(t, statusById, depById)).join("\n")}`);
    }),
};

// --- get_by_code ------------------------------------------------------------------

/** Il prefisso del progetto da 2 a 6 caratteri, come il server (`automationOrigin`, i codici dei progetti). */
const CODE_RE = /^[A-Za-z][A-Za-z0-9]{1,5}-(R?)(\d{1,9})$/;

const getByCode: ToolDef = {
  name: "get_by_code",
  description:
    "Legge una task o una richiesta dal suo codice: «ACQ-12» è una task, «ACQ-R3» una richiesta (R<n>). Restituisce stato, reparto e taglia (task) o stato, urgenza e taglia (richiesta), con la descrizione.",
  inputSchema: { code: z.string().min(3).max(32).describe("Il codice, es. ACQ-12 o ACQ-R3.") },
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const code = String(args.code).trim().toUpperCase();
      const m = CODE_RE.exec(code);
      if (!m) return errorResult(`'${String(args.code)}' non è un codice: si scrive come ACQ-12 (task) o ACQ-R3 (richiesta).`);
      if (m[1] === "R") {
        const r = await ctx.client.getRequestByCode(code);
        const merged = r.mergedIntoCode ? `, unita in ${r.mergedIntoCode}` : "";
        return textResult(
          `Richiesta ${r.code}: ${r.title}\nstato: ${r.status}${merged}, urgenza: ${r.urgency ?? "—"}, taglia: ${r.size ?? "—"}, task collegate: ${r.taskIds?.length ?? 0} (id: ${r.id})\n\n${r.description || "(nessuna descrizione)"}`,
        );
      }
      const t = await ctx.client.getTaskByCode(code);
      const [statuses, departments] = await Promise.all([ctx.client.listProjectStatuses(t.projectId), ctx.client.listDepartments()]);
      const line = taskLine(t, new Map(statuses.map((s) => [s.id, s])), new Map(departments.map((d) => [d.id, d])));
      return textResult(`Task ${line.slice(2)}\n\n${t.description || "(nessuna descrizione)"}`);
    }),
};

export const taskTools: ToolDef[] = [listTaskFields, listTasks, getByCode];

// --- update_task -------------------------------------------------------------------
//
// Lotto 2 della parità (decisione di 46): una task per codice o per id, coi campi
// che si cambiano dall'app, in parole. Copre «sposta ACQ-12 a giovedì»: il GIORNO
// è la sistemazione personale di chi ha la task nella sua settimana
// (`PUT /api/tasks/:id/day`, 1–5), la SETTIMANA è un campo della task.

const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** I giorni lavorativi in parole (italiano e inglese, con o senza accento) → 1–5; sabato e domenica → 6, 7. */
const WEEKDAYS: Record<string, number> = {
  lunedi: 1, lun: 1, monday: 1, mon: 1,
  martedi: 2, mar: 2, tuesday: 2, tue: 2,
  mercoledi: 3, mer: 3, wednesday: 3, wed: 3,
  giovedi: 4, gio: 4, thursday: 4, thu: 4,
  venerdi: 5, ven: 5, friday: 5, fri: 5,
  sabato: 6, sab: 6, saturday: 6, sat: 6,
  domenica: 7, dom: 7, sunday: 7, sun: 7,
};
const DAY_NAMES = ["", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];

const plain = (s: string) => s.trim().toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Il giorno della settimana ISO di una data AAAA-MM-GG (1 = lunedì … 7 = domenica). */
function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`);
  return ((d.getUTCDay() + 6) % 7) + 1;
}

/** La settimana ISO (`2026-W49`) di una data AAAA-MM-GG: la regola dello shared (`@stubwise/shared`, tasks/weeks). */
export function isoWeekOf(date: string): string {
  return mondayToIsoWeek(date);
}

function validDate(s: string): boolean {
  if (!ISO_DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const updateTask: ToolDef = {
  name: "update_task",
  description:
    "Modifica una task per CODICE (es. ACQ-12) o per id: stato (per nome, quelli del progetto), assegnatario ('me', 'none', email o nome, anche «Claude»), settimana (ISO 2026-W49, una data, o 'none'), giorno (lunedì–venerdì, 1–5, una data, o 'none'), priorità (low, medium, high, urgent), reparto (per nome), taglia (XS–XL o 'none'), cliente del progetto (per nome o id, solo uno attivo; 'none' lo toglie), tipo di task del progetto (per nome o id, solo uno attivo: porta la task ad attività; 'none' lo toglie). Cambia solo i campi dati. " +
    "«Sposta ACQ-12 a giovedì» è `day: \"giovedì\"`: il giorno vale nella settimana della task, ed è la sistemazione personale di chi ce l'ha in carico (solo l'assegnatario la imposta). " +
    "Assegnare l'utente «Claude» avvia il lavoro come `run_ticket`: serve `runs.start`, passa dal gate del piano e spende budget. Prima di chiamarlo di' all'utente in una riga cosa cambi e su quale task.",
  inputSchema: {
    task: z.string().min(3).max(64).describe("Il codice della task (ACQ-12) o il suo id."),
    status: z.string().min(1).max(100).optional().describe("Il nuovo stato, per nome (vedi list_task_fields)."),
    assignee: z.string().min(1).max(320).optional().describe("'me', 'none', l'email o il nome di una persona, o «Claude»."),
    week: z.string().min(1).max(20).optional().describe("La settimana pianificata: ISO (2026-W49), una data AAAA-MM-GG, o 'none' per toglierla."),
    day: z.union([z.string().min(1).max(20), z.number().int()]).optional().describe("Il giorno nella settimana: lunedì–venerdì, 1–5, una data AAAA-MM-GG, o 'none'."),
    priority: z.enum(PRIORITIES).optional().describe("La priorità."),
    department: z.string().min(1).max(100).optional().describe("Il reparto, per nome (vedi list_task_fields)."),
    size: z.string().min(1).max(5).optional().describe("La taglia: XS, S, M, L, XL o 'none'."),
    client: z.string().min(1).max(200).optional().describe("Il cliente del progetto, per nome o id (vedi list_task_fields), o 'none' per toglierlo."),
    taskType: z.string().min(1).max(200).optional().describe("Il tipo di task del progetto, per nome o id (vedi list_task_fields), o 'none' per toglierlo. Un tipo porta la task ad attività."),
  },
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const fields = ["status", "assignee", "week", "day", "priority", "department", "size", "client", "taskType"] as const;
      if (fields.every((f) => args[f] === undefined)) {
        return errorResult(`Per ${String(args.task)} non c'è niente da cambiare: dai almeno uno fra ${fields.join(", ")}.`);
      }

      // La task: per codice si legge intera, per id dal ticket (progetto) e, se serve, dalla risposta del PATCH.
      const raw = String(args.task).trim();
      let taskId: string;
      let projectId: string;
      let label: string;
      let plannedWeek: string | null | undefined;
      let taskAssignee: string | null;
      if (UUID_RE.test(raw)) {
        const ticket = await ctx.client.getTicket(raw);
        taskId = raw;
        projectId = ticket.projectId;
        taskAssignee = ticket.assigneeId;
        label = `la task ${raw}`;
      } else {
        const code = raw.toUpperCase();
        const m = CODE_RE.exec(code);
        if (!m || m[1] === "R") return errorResult(`'${raw}' non è il codice di una task: si scrive come ACQ-12 (o si dà l'id).`);
        const t = await ctx.client.getTaskByCode(code);
        taskId = t.id;
        projectId = t.projectId;
        label = t.code;
        taskAssignee = t.assigneeId;
        // È la settimana EFFETTIVA: il server la dà già slittata (`loadTaskViews`,
        // `stubwise_effective_week`), la stessa che controlla `PUT …/day`.
        plannedWeek = t.plannedWeek ?? null;
      }

      const problems: string[] = [];
      const patch: Record<string, unknown> = {};
      const said: string[] = [];

      if (args.status !== undefined) {
        const statuses = await ctx.client.listProjectStatuses(projectId);
        const hit = statuses.find((s) => norm(s.name) === norm(String(args.status)));
        if (hit) {
          patch.statusId = hit.id;
          said.push(`stato: ${hit.name}`);
        } else problems.push(`stato sconosciuto: ${String(args.status)} (validi: ${statuses.map((s) => s.name).join(", ")})`);
      }
      if (args.department !== undefined) {
        const departments = await ctx.client.listDepartments();
        const hit = departments.find((d) => norm(d.name) === norm(String(args.department)));
        if (hit) {
          patch.departmentId = hit.id;
          said.push(`reparto: ${hit.name}`);
        } else problems.push(`reparto sconosciuto: ${String(args.department)} (validi: ${departments.map((d) => d.name).join(", ")})`);
      }
      let claude = false;
      if (args.assignee !== undefined) {
        const a = await resolveAssignee(ctx, String(args.assignee));
        if (a.ok) {
          patch.assigneeId = a.id;
          claude = a.claude;
          said.push(`assegnatario: ${a.label}`);
        } else problems.push(a.problem);
      }
      if (args.client !== undefined) {
        const wanted = String(args.client).trim();
        if (norm(wanted) === "none") {
          patch.clientId = null;
          said.push("cliente: nessuno");
        } else {
          // Solo un cliente ATTIVO si mette su una task (il server risponde invalid_client a un archiviato).
          const live = (await ctx.client.listProjectClients(projectId)).filter((c) => c.archivedAt === null);
          const hit = live.find((c) => c.id === wanted || norm(c.name) === norm(wanted));
          if (hit) {
            patch.clientId = hit.id;
            said.push(`cliente: ${hit.name}`);
          } else problems.push(`cliente sconosciuto: ${wanted} (validi: ${live.map((c) => c.name).join(", ") || "nessuno"}, none)`);
        }
      }
      if (args.taskType !== undefined) {
        const wanted = String(args.taskType).trim();
        if (norm(wanted) === "none") {
          patch.taskTypeId = null;
          said.push("tipo: nessuno");
        } else {
          // Solo un tipo ATTIVO si mette su una task (il server risponde invalid_task_type a un archiviato).
          const live = (await ctx.client.listProjectTaskTypes(projectId)).filter((x) => x.archivedAt === null);
          const hit = live.find((x) => x.id === wanted || norm(x.name) === norm(wanted));
          if (hit) {
            patch.taskTypeId = hit.id;
            said.push(`tipo: ${hit.name}`);
          } else problems.push(`tipo di task sconosciuto: ${wanted} (validi: ${live.map((x) => x.name).join(", ") || "nessuno"}, none)`);
        }
      }
      if (args.priority !== undefined) {
        patch.priority = args.priority;
        said.push(`priorità: ${String(args.priority)}`);
      }
      if (args.size !== undefined) {
        const size = norm(String(args.size)) === "none" ? null : String(args.size).trim().toUpperCase();
        if (size !== null && !(SIZES as readonly string[]).includes(size)) problems.push(`taglia sconosciuta: ${String(args.size)} (valide: ${SIZES.join(", ")}, none)`);
        else {
          patch.size = size;
          said.push(`taglia: ${size ?? "nessuna"}`);
        }
      }

      // La settimana: data o ISO; `none` la toglie.
      let week: string | null | undefined;
      if (args.week !== undefined) {
        const w = String(args.week).trim();
        const now = currentIsoWeek(new Date());
        if (norm(w) === "none") week = null;
        else if (["this", "questa", "corrente"].includes(plain(w))) week = now;
        else if (["next", "prossima"].includes(plain(w))) week = addWeeks(now, 1);
        else if (isIsoWeek(w.toUpperCase())) week = w.toUpperCase();
        else if (validDate(w)) week = isoWeekOf(w);
        else problems.push(`settimana non valida: ${w} (si scrive 2026-W49, this, next, una data AAAA-MM-GG, oppure none)`);
      }

      // Il giorno: 1–5, un nome, una data (che dice anche la settimana), o `none`.
      let day: number | null | undefined;
      if (args.day !== undefined) {
        const d = String(args.day).trim();
        let n: number | null | undefined;
        if (norm(d) === "none") n = null;
        else if (/^\d$/.test(d)) n = Number(d);
        else if (validDate(d)) {
          n = isoWeekday(d);
          const fromDate = isoWeekOf(d);
          if (week !== undefined && week !== fromDate) problems.push(`il giorno ${d} non è nella settimana ${String(week)}`);
          week = fromDate;
        } else if (WEEKDAYS[plain(d)] !== undefined) n = WEEKDAYS[plain(d)];
        else problems.push(`giorno non valido: ${d} (lunedì–venerdì, 1–5, una data AAAA-MM-GG, o none)`);
        if (n !== undefined && n !== null && (n < 1 || n > 5)) problems.push(`${DAY_NAMES[n] || d} non è un giorno lavorativo: il giorno va da lunedì a venerdì`);
        else day = n;
      }

      // Una settimana data dall'utente si manda SEMPRE e decide il server: «questa
      // settimana» su una task slittata è già la sua settimana effettiva, ma va ripianificata.
      if (week !== undefined && (args.week !== undefined || week !== plannedWeek)) {
        patch.plannedWeek = week;
        said.push(`settimana: ${week ?? "nessuna"}`);
      }
      const dayWeek = week !== undefined ? week : plannedWeek;
      if (day !== undefined && dayWeek === undefined) {
        problems.push(`per mettere ${label} in un giorno serve la settimana: dalla col campo week, dai il giorno come data, o usa il codice della task`);
      } else if (day !== undefined && day !== null && dayWeek === null) {
        problems.push(`${label} non è pianificata in nessuna settimana: dalla col campo week, o dai il giorno come data`);
      }
      // Il giorno è la sistemazione di CHI HA la task: dopo il cambio, l'assegnatario dev'essere chi chiama.
      if (day !== undefined && problems.length === 0) {
        const me = await ctx.client.getMe();
        const after = "assigneeId" in patch ? (patch.assigneeId as string | null) : taskAssignee;
        if (after !== me.id) {
          problems.push(`il giorno lo sistema solo chi ha la task in carico, e ${label} ${after === null ? "non è assegnata a nessuno" : "non è assegnata a te"}: cambia l'assegnatario o lascia stare il giorno`);
        }
      }
      if (problems.length > 0) return errorResult(`Non cambio ${label}: ${problems.join("; ")}.`);

      let updated: { plannedWeek?: string | null } | undefined;
      if (Object.keys(patch).length > 0) updated = await ctx.client.patchTask(taskId, patch);
      if (day !== undefined) {
        const w = (week !== undefined ? week : (updated?.plannedWeek ?? plannedWeek)) as string;
        try {
          await ctx.client.setTaskDay(taskId, { week: w, day });
        } catch (err) {
          // I campi sono già scritti: si dice cosa è fatto e cosa no.
          const why = err instanceof Error ? err.message : String(err);
          const done = said.length > 0 ? `Aggiornata ${label}: ${said.join(", ")}; il giorno` : `Per ${label} il giorno`;
          return errorResult(`${done} NON è stato impostato: ${why}`);
        }
        said.push(day === null ? `giorno: nessuno (${w})` : `giorno: ${DAY_NAMES[day]} (${w})`);
      }
      const after = claude ? `\n${CLAUDE_ASSIGNED_LINE}` : "";
      return textResult(`Aggiornata ${label}: ${said.length > 0 ? said.join(", ") : "niente da cambiare, era già così"}.${after}`);
    }),
};

export const taskWriteTools: ToolDef[] = [updateTask];
