import type { BacklogItemStatus, TicketPriority, TicketStatus, TicketType } from "@stubwise/shared";
import { z } from "zod";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type {
  InboxItemSummary,
  InboxPulseProposal,
  ProjectBriefSummary,
  ProjectDecisionSummary,
  Urgency,
} from "../client.js";
import { appendNotice } from "../notices.js";
import { resolveProject, runTool, textResult } from "./shared.js";
import { taskTools } from "./tasks.js";
import type { ToolContext, ToolDef, ToolResult } from "./types.js";

/**
 * Normalizza `statuses` di `list_tickets`, accettato sia come array di stringhe
 * sia come CSV (comodo per chi lo passa a mano). Ritorna `undefined` quando
 * vuoto, così il filtro non viene inviato affatto.
 */
function normalizeStatuses(value: string[] | string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : value.split(",");
  const cleaned = list.map((s) => s.trim()).filter((s) => s.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

// --- list_projects ----------------------------------------------------------

const listProjects: ToolDef = {
  name: "list_projects",
  description:
    "Elenca tutti i progetti Stubwise dell'istanza (nome, descrizione quando c'è, slug, id). Lo slug serve agli altri tool per indicare il progetto.",
  inputSchema: {},
  handler: (_args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const projects = await ctx.client.listProjects();
      if (projects.length === 0) return textResult("Nessun progetto visibile con questo token.");
      const lines = projects.map((p) => {
        const description = p.description?.trim();
        return `- ${p.name} (slug: ${p.slug}, id: ${p.id})${description ? ` — ${description}` : ""}`;
      });
      return textResult(`Progetti (${projects.length}):\n${lines.join("\n")}`);
    }),
};

// --- list_backlog -----------------------------------------------------------

const listBacklogInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  status: z
    .string()
    .optional()
    .describe("Filtra per stato dell'item di backlog: new, refining, ready, converted, archived."),
  urgency: z
    .string()
    .optional()
    .describe("Filtra per urgenza (scala priority): low, medium, high, urgent."),
  q: z.string().optional().describe("Ricerca testuale libera."),
  limit: z.number().int().positive().optional().describe("Numero massimo di item."),
};

const listBacklog: ToolDef = {
  name: "list_backlog",
  description:
    "Mostra cosa c'è nel backlog di discovery di un progetto (idee/feature in raffinamento). Ogni voce ha id, titolo, stato, urgenza, effort e rischio. Risolve il progetto dallo slug 'project' o dal repo collegato.",
  inputSchema: listBacklogInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;

      const page = await ctx.client.listBacklog({
        projectId: resolved.project.id,
        status: args.status as BacklogItemStatus | undefined,
        urgency: args.urgency as Urgency | undefined,
        q: args.q as string | undefined,
        limit: args.limit as number | undefined,
      });

      if (page.items.length === 0) {
        return textResult(`Nessuna voce di backlog per il progetto '${resolved.project.slug}'.`);
      }

      const lines = page.items.map((item) => {
        const parts = [`stato: ${item.status}`];
        if (item.urgency) parts.push(`urgenza: ${item.urgency}`);
        if (item.effort !== null) parts.push(`effort: ${item.effort}`);
        if (item.risk) parts.push(`rischio: ${item.risk}`);
        return `- ${item.title} [${parts.join(", ")}] (id: ${item.id})`;
      });
      return textResult(
        `Backlog di '${resolved.project.slug}' (${page.items.length}):\n${lines.join("\n")}`,
      );
    }),
};

// --- get_backlog_item -------------------------------------------------------

const getBacklogItemInput = {
  id: z.string().uuid().describe("UUID della voce di backlog."),
};

const getBacklogItem: ToolDef = {
  name: "get_backlog_item",
  description:
    "Recupera una singola voce di backlog per id, con i metadati e il DOCUMENTO completo (il contenuto testuale del refinement). Usalo per leggere il dettaglio prima di raffinare o convertire in ticket.",
  inputSchema: getBacklogItemInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const item = await ctx.client.getBacklogItem(args.id as string);
      const meta = {
        id: item.id,
        projectId: item.projectId,
        title: item.title,
        status: item.status,
        urgency: item.urgency,
        effort: item.effort,
        risk: item.risk,
        riskNote: item.riskNote,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
      const plan = item.implementationPlan ?? "(nessun piano di implementazione)";
      const origin = item.originContent ?? "(nessun contenuto d'origine: nessun design attivo)";
      return textResult(
        `${JSON.stringify(meta, null, 2)}\n\n--- Documento ---\n${item.document}` +
          `\n\n--- Piano di implementazione ---\n${plan}` +
          `\n\n--- Contenuto d'origine ---\n${origin}`,
      );
    }),
};

// --- list_tickets -----------------------------------------------------------

const listTicketsInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  statuses: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .describe(
      "Filtra per stati (array di stringhe o CSV): open, triaged, in_progress, in_review, done, closed.",
    ),
  type: z
    .string()
    .optional()
    .describe("Filtra per tipo di ticket: bug, feature, task, feedback, review."),
  priority: z.string().optional().describe("Filtra per priorità: low, medium, high, urgent."),
  q: z.string().optional().describe("Ricerca testuale libera."),
  limit: z.number().int().positive().optional().describe("Numero massimo di ticket."),
};

const listTickets: ToolDef = {
  name: "list_tickets",
  description:
    "Elenca i ticket di un progetto (number, title, status, type, priority), con filtri opzionali per stato/tipo/priorità e ricerca testuale. Risolve il progetto dallo slug 'project' o dal repo collegato.",
  inputSchema: listTicketsInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;

      const page = await ctx.client.listTickets({
        projectId: resolved.project.id,
        statuses: normalizeStatuses(args.statuses as string[] | string | undefined) as
          | TicketStatus[]
          | undefined,
        type: args.type as TicketType | undefined,
        priority: args.priority as TicketPriority | undefined,
        q: args.q as string | undefined,
        limit: args.limit as number | undefined,
      });

      if (page.items.length === 0) {
        return textResult(`Nessun ticket per il progetto '${resolved.project.slug}'.`);
      }

      const lines = page.items.map(
        (t) =>
          `- #${t.number} ${t.title} [stato: ${t.status}, tipo: ${t.type}, priorità: ${t.priority}] (id: ${t.id})`,
      );
      return textResult(
        `Ticket di '${resolved.project.slug}' (${page.items.length}):\n${lines.join("\n")}`,
      );
    }),
};

// --- get_ticket -------------------------------------------------------------

const getTicketInput = {
  id: z.string().uuid().describe("UUID del ticket."),
};

const getTicket: ToolDef = {
  name: "get_ticket",
  description:
    "Recupera un singolo ticket per id, con tutti i campi (titolo, corpo, tipo, priorità, stato, labels, assegnatario). Usalo per leggere il dettaglio di un ticket.",
  inputSchema: getTicketInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const ticket = await ctx.client.getTicket(args.id as string);
      // Corpo e piano/origine possono essere lunghi: fuori dal JSON dei metadati,
      // in sezioni leggibili con empty state esplicito quando null.
      const { implementationPlan, originContent, ...meta } = ticket;
      const plan = implementationPlan ?? "(nessun piano di implementazione)";
      const origin = originContent ?? "(nessun contenuto d'origine: nessun design attivo)";
      return textResult(
        `${JSON.stringify(meta, null, 2)}` +
          `\n\n--- Piano di implementazione ---\n${plan}` +
          `\n\n--- Contenuto d'origine ---\n${origin}`,
      );
    }),
};

// --- list_proposals ---------------------------------------------------------

/** "fermo da N giorni", con il singolare quando serve. */
function idleLabel(days: number): string {
  return days === 1 ? "fermo da 1 giorno" : `fermo da ${days} giorni`;
}

/** Una proposta come riga numerata, con i metadati che ne hanno deciso l'ordine. */
function proposalLine(proposal: InboxPulseProposal, index: number): string {
  const parts = [
    `urgenza: ${proposal.urgency ?? "non stimata"}`,
    `effort: ${proposal.effort ?? "non stimato"}`,
  ];
  // Da 0, come option_index di decide_pulse_proposal e gli altri elenchi (revisione del lotto 1, M2).
  return `  ${index}. ${proposal.title} [${parts.join(", ")}] (backlog id: ${proposal.backlogItemId})`;
}

/**
 * Rende una riga di pulse. Il blocco `pulse` è OPZIONALE — il server lo omette
 * quando il payload non è leggibile o non è allineato alle opzioni — e la sua
 * assenza NON è un errore: la proposta esiste comunque, si perde solo il
 * dettaglio, che resta leggibile dall'inbox web. Nessuna deduzione dell'indice
 * da altre fonti: senza il blocco non si nomina nessuna voce.
 */
function renderPulseItem(item: InboxItemSummary): string {
  const lines: string[] = [];
  if (item.pulse) {
    lines.push(
      `- ${item.pulse.projectName} — ${idleLabel(item.pulse.idleDays)} (notifica: ${item.id})`,
    );
    if (item.pulse.proposals.length === 0) {
      lines.push("  (nessuna proposta elencata)");
    } else {
      lines.push(...item.pulse.proposals.map(proposalLine));
    }
  } else {
    lines.push(`- ${item.text} (notifica: ${item.id})`);
    lines.push("  (dettaglio delle proposte non disponibile qui: aprila nell'inbox della web app)");
  }
  if (item.url) lines.push(`  Apri: ${item.url}`);
  return lines.join("\n");
}

const listProposals: ToolDef = {
  name: "list_proposals",
  description:
    "Elenca le proposte APERTE del pulse proattivo indirizzate A TE (l'utente del token): per ogni progetto fermo, le voci di backlog da cui Stubwise suggerisce di ripartire, con urgenza, effort e id della voce. " +
    "Per sceglierne una: decide_pulse_proposal, con l'id della notifica e il numero della proposta nell'elenco; il resto (ticket + run che si ferma sull'approvazione del piano) parte da solo, come dalla card in inbox. " +
    "Il pulse è per DESTINATARIO, non per progetto: una lista vuota significa solo che a te non ne è arrivato nessuno di aperto — non che i progetti non abbiano proposte.",
  inputSchema: {},
  handler: (_args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const page = await ctx.client.listInbox({ status: "open", kind: "project.pulse" });

      if (page.items.length === 0) {
        // Lista vuota = risposta legittima, non un errore: si spiega perché può
        // essere vuota, così nessuno la legge come "il progetto non ha proposte".
        return textResult(
          "Nessuna proposta del pulse aperta per te.\n" +
            "Il pulse arriva solo a chi ne è destinatario (maintainer e chi segue il progetto) e solo sui progetti che lo hanno acceso: l'assenza qui non dice nulla sul backlog di un progetto (per quello usa list_backlog).",
        );
      }

      const blocks = page.items.map(renderPulseItem);
      return textResult(
        `Proposte del pulse aperte per te (${page.items.length}):\n${blocks.join("\n")}\n\n` +
          "Per sceglierne una: decide_pulse_proposal con l'id della notifica e option_index = il numero della proposta. " +
          "Una volta scelta, la voce diventa un ticket e il run si ferma sull'approvazione del piano di un maintainer.",
      );
    }),
};

// --- list_mail_proposals -----------------------------------------------------

/** Una proposta della posta come la dà `GET /api/me/mail/proposals` (i soli campi che il tool mostra). */
interface MailProposalView {
  id: string;
  kind?: "email" | "calendar" | "meeting";
  status: string;
  actions?: Array<{ type: string; label: string; args?: Record<string, unknown> }>;
  blockedIndices?: number[];
  /** Le azioni chiuse DA SOLE (chiusure per azione, 0263): stanno in `blockedIndices`, ma non per un permesso. */
  autoDone?: Array<{ index: number; result?: { code?: string | null } | null }>;
  canConfirm?: boolean;
  canAlreadyDone?: boolean;
  canHand?: boolean;
  canReassign?: boolean;
  origin?: { from: string; subject: string | null } | null;
  calendarOrigin?: { title: string | null } | null;
  meetingOrigin?: { title: string | null } | null;
  /** Date e fonti (10 dic 2026): la nascita della catena, l'ultima modifica vera, le fonti in ordine. */
  createdAt?: string;
  /** La nascita della catena delle superate: è la data «creata» da mostrare; null = vale `createdAt`. */
  chainCreatedAt?: string | null;
  updatedAt?: string | null;
  sources?: MailProposalSourceView[];
  /** Il riassunto della classificazione (NON FIDATO, scritto dal modello); null o assente = nessuno. */
  summary?: string | null;
}

/** Una fonte della proposta; `from`/`subject` null = il server li nasconde (una mail di un altro thread su cui non eri). */
interface MailProposalSourceView {
  kind?: "email" | "release";
  role?: string;
  at?: string | null;
  from?: string | null;
  subject?: string | null;
  releaseCode?: string | null;
  actionIndices?: number[];
}

/** Il ruolo di una fonte in parole, come nell'app. */
const SOURCE_ROLE: Record<string, string> = {
  origin: "mail d'origine",
  superseded: "mail precedente",
  auto_done: "ha chiuso un'azione",
  closure: "l'ha chiusa",
  seems_done: "Sembra fatta",
};

/** Una riga per fonte: ruolo, cosa (mittente e oggetto, «una mail» se nascosti, o il rilascio), quando, su quali azioni. */
function renderMailProposalSource(source: MailProposalSourceView): string {
  const role = SOURCE_ROLE[source.role ?? ""] ?? source.role ?? "fonte";
  const what =
    source.kind === "release"
      ? `rilascio ${source.releaseCode ?? ""}`.trim()
      : source.from || source.subject
        ? `${source.from ?? "mittente nascosto"}${source.subject ? ` — "${source.subject}"` : ""}`
        : "una mail";
  const actions = (source.actionIndices ?? []).length > 0 ? ` (azion${source.actionIndices!.length > 1 ? "i" : "e"} ${source.actionIndices!.join(", ")})` : "";
  return `    · ${role}: ${what}${source.at ? `, ${source.at}` : ""}${actions}`;
}

const KIND_LABEL = { email: "email", calendar: "calendario", meeting: "riunione" } as const;

/**
 * Una proposta da decidere, con l'id che vuole decide_mail_proposal (quello
 * della vista: la proposta, o l'appuntamento per le proposte del calendario) e
 * le azioni numerate come gli `indices` di confirm (revisione del lotto 1, I1).
 */
function renderMailProposal(p: MailProposalView): string {
  const kind = p.kind ?? "email";
  const what = p.origin
    ? `${p.origin.from || "mittente sconosciuto"}${p.origin.subject ? ` — "${p.origin.subject}"` : ""}`
    : (p.calendarOrigin?.title ?? p.meetingOrigin?.title ?? "(senza titolo)");
  const status = p.status === "handed" ? "passata al progetto" : "da decidere";
  const blocked = new Set(p.blockedIndices ?? []);
  // Un'azione chiusa da sola sta fra le bloccate, ma il motivo è un altro: lo si dice com'è.
  const autoDone = new Map((p.autoDone ?? []).map((d) => [d.index, d.result?.code ?? null]));
  // Una proposta che chiede il PROGETTO non ha azioni da confermare: si sceglie fra i candidati (revisione del lotto 6, M4).
  const choose = (p.actions ?? []).find((a) => a.type === "choose_project");
  const candidates = Array.isArray(choose?.args?.projectIds) ? (choose!.args!.projectIds as string[]) : [];
  const actions = choose
    ? [
        `    scegli il progetto (choose_project con project_id): ${candidates.join(", ") || "nessun candidato"}` +
          // La posta accetta anche un altro progetto che chi sceglie vede (4 dic 2026); il calendario solo i candidati.
          (p.calendarOrigin ? "" : " — oppure un altro progetto che vedi (list_projects)"),
      ]
    : (p.actions ?? []).map((a, i) => {
        const note = autoDone.has(i)
          ? ` (fatta da sola${autoDone.get(i) ? `: ${autoDone.get(i)}` : ""}: non si conferma di nuovo)`
          : blocked.has(i)
            ? " (bloccata: ti manca il permesso nel progetto)"
            : "";
        return `    ${i}. ${a.label || a.type}${note}`;
      });
  const can = [p.canConfirm ? "confermare" : null, p.canAlreadyDone ? "segnare già fatta" : null, p.canHand ? "passare" : null, p.canReassign ? "spostare" : null].filter(Boolean);
  const sources = p.sources ?? [];
  // «Creata» è la catena (come l'app); `createdAt` è la riga, che ordina l'elenco.
  const created = p.chainCreatedAt ?? p.createdAt;
  return [
    `- [${KIND_LABEL[kind] ?? kind}] ${what} (proposta: ${p.id}, ${status})`,
    ...(created ? [`  creata ${created}${p.updatedAt ? ` · aggiornata ${p.updatedAt}` : ""}`] : []),
    // Su una «Quale progetto?» non ci sono azioni: il riassunto è l'unica descrizione (come l'app).
    ...(choose && p.summary ? [`  di cosa parla (riassunto del modello): ${p.summary.replace(/\s+/g, " ")}`] : []),
    ...actions,
    ...(sources.length > 0 ? ["  fonti:", ...sources.map(renderMailProposalSource)] : []),
    `  si può: ${can.length > 0 ? can.join(", ") : "solo non fare nulla"}`,
  ].join("\n");
}

const listMailProposals: ToolDef = {
  name: "list_mail_proposals",
  description:
    "Elenca le proposte nate dalla posta, dal calendario o da una riunione che ASPETTANO TE (da decidere, o passate al progetto e decidibili da te), come «Da decidere» nell'app: per ognuna l'id da passare a decide_mail_proposal, l'origine (mittente e oggetto, o il titolo dell'appuntamento), quando è nata e l'ultima volta che è cambiata, le FONTI in ordine (la mail d'origine, le mail precedenti, quelle che hanno chiuso azioni, i «Sembra fatta», i rilasci: data e ora UTC, e «una mail» quando il mittente di una mail di un altro thread ti è nascosto), le azioni proposte NUMERATE come gli `indices` di confirm, quelle bloccate da un permesso e cosa puoi fare. " +
    "Per deciderne una: decide_mail_proposal con l'id della PROPOSTA. Aggiungere un incaricato come membro del progetto resta dell'app (chiede la riconferma). " +
    "La proposta è per DESTINATARIO, non per casella: solo il proprietario della casella la vede (mai un admin), e una lista vuota significa solo che a te non ne aspetta nessuna.",
  inputSchema: {},
  handler: (_args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const res = await ctx.client.callAction({ method: "GET", path: "/api/me/mail/proposals" }, {});
      const items = (((res.data ?? {}) as { items?: MailProposalView[] }).items ?? []).filter((p) => p.status === "open" || p.status === "handed");
      if (items.length === 0) {
        return textResult(
          "Nessuna proposta dalla posta o dal calendario da decidere per te.\n" +
            "Arrivano solo al proprietario della casella collegata (Preferenze → Account), solo per email/eventi che rientrano nelle regole di routing di un progetto: l'assenza qui non dice nulla sulla posta non ancora trattata.",
        );
      }
      return textResult(
        `Proposte da decidere (${items.length}):\n${items.map(renderMailProposal).join("\n")}\n\n` +
          "Per deciderne una: decide_mail_proposal con l'id della proposta (confirm, ignore, hand, reassign, choose_project); con confirm, `indices` sono i numeri qui sopra (senza, tutte).",
      );
    }),
};

// --- get_project_brief ------------------------------------------------------

/** Il periodo coperto, come lo legge un umano. */
function briefPeriod(brief: ProjectBriefSummary): string {
  return `${brief.periodStart} → ${brief.periodEnd}`;
}

const getProjectBriefInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
};

const getProjectBrief: ToolDef = {
  name: "get_project_brief",
  description:
    "Restituisce l'ULTIMO brief settimanale di un progetto: il resoconto in markdown, scritto per chi NON legge codice, di cosa è successo nella settimana (dove siamo, cosa è cambiato, cosa è fermo, cosa serve). " +
    "Serve a SAPERE come sta un progetto senza scorrere ticket e PR, e a riusarne il testo (in una mail, in una nota di rilascio, in una risposta a chi chiede 'a che punto siamo'). " +
    "Il brief lo genera il worker una volta a settimana, solo sui progetti che lo hanno acceso: se non c'è, non è un errore — semplicemente il progetto non ne ha ancora uno.",
  inputSchema: getProjectBriefInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;
      const { project } = resolved;

      const briefs = await ctx.client.listProjectBriefs(project.id, 1);
      const brief = briefs[0];
      if (!brief) {
        return textResult(
          `Nessun brief settimanale per '${project.name}'.\n` +
            "Il brief si accende per progetto (Progetto → Brief settimanale) e lo genera il worker una volta a settimana: l'assenza qui non dice nulla sullo stato del progetto (per quello usa list_tickets o list_backlog).",
        );
      }

      if (brief.status !== "done") {
        // Un brief accodato o in generazione NON si spaccia per pronto: chi
        // legge deve sapere che fra qualche minuto ci sarà un testo.
        return textResult(
          `Il brief di '${project.name}' per il periodo ${briefPeriod(brief)} è ancora in corso (stato: ${brief.status}).\n` +
            (brief.status === "failed"
              ? "La generazione è fallita: si rilancia dalla pagina del brief nella web app (Rigenera)."
              : "Riprova fra qualche minuto: lo genera il worker al prossimo tick."),
        );
      }

      const text = brief.summary?.trim();
      if (!text) {
        // Caso previsto, non un guasto: istanza senza provider AI configurato.
        return textResult(
          `Il brief di '${project.name}' per il periodo ${briefPeriod(brief)} esiste ma è senza testo: l'istanza non ha un provider AI utilizzabile per generarlo.`,
        );
      }

      return textResult(
        `Brief settimanale di ${project.name} — periodo ${briefPeriod(brief)} (brief id: ${brief.id}):\n\n${text}`,
      );
    }),
};

/** Tutti i tool di lettura, nell'ordine di registrazione. */
// --- list_decisions ---------------------------------------------------------

/** Da dove viene la decisione, a parole: la sorgente cruda non dice niente. */
const DECISION_SOURCE_LABEL: Record<ProjectDecisionSummary["source"], string> = {
  ask_user: "risposta a una domanda dell'agente",
  plan_review: "gate di approvazione del piano",
  pulse: "proposta del pulse accettata",
  manual: "registrata a mano",
};

/** Una decisione come blocco di testo per il tool. */
function renderDecision(row: ProjectDecisionSummary): string {
  const lines = [
    `- ${row.decidedAt.slice(0, 10)} — ${row.title}${row.supersededById ? " [SUPERATA]" : ""}`,
    `  Decisione: ${row.decision}`,
  ];
  if (row.context) lines.push(`  Contesto: ${row.context}`);
  if (row.consequences) lines.push(`  Conseguenze: ${row.consequences}`);
  lines.push(
    `  Origine: ${DECISION_SOURCE_LABEL[row.source] ?? row.source}` +
      (row.decidedBy ? ` · decisa da ${row.decidedBy.email}` : " · nessun attore registrato") +
      (row.ticketNumber !== null ? ` · ticket #${row.ticketNumber}` : ""),
  );
  return lines.join("\n");
}

const listDecisionsInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  limit: z.number().int().min(1).max(100).optional().describe("Quante decisioni (default 20)."),
  source: z
    .enum(["ask_user", "plan_review", "pulse", "manual"])
    .optional()
    .describe("Filtra per origine della decisione."),
};

const listDecisions: ToolDef = {
  name: "list_decisions",
  description:
    "Elenca le DECISIONI già prese su un progetto: risposte alle domande dell'agente, piani approvati o rifiutati con indicazioni, proposte del pulse accettate, e le voci registrate a mano. " +
    "Sono FATTI decisi da persone, non narrativa: il registro non è mai scritto dall'AI, i testi automatici vengono da template. Usalo PRIMA di proporre una soluzione, per non riproporre un'alternativa che il team ha già scartato, e per capire perché il codice è come è. " +
    "Una decisione marcata [SUPERATA] è stata sostituita da una più recente: resta nel registro perché è comunque accaduta. Una lista vuota significa solo che nessuno ha ancora registrato niente su quel progetto.",
  inputSchema: listDecisionsInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;
      const { project } = resolved;

      const rows = await ctx.client.listProjectDecisions(project.id, {
        limit: (args.limit as number | undefined) ?? 20,
        ...(args.source ? { source: args.source as string } : {}),
      });

      if (rows.length === 0) {
        return textResult(
          `Nessuna decisione registrata su '${project.name}'` +
            (args.source ? ` con origine '${String(args.source)}'.` : ".") +
            "\nIl registro si riempie da solo quando qualcuno risponde a una domanda dell'agente, approva o rifiuta un piano con indicazioni, o accetta una proposta del pulse; le voci a mano si aggiungono dai Docs del progetto.",
        );
      }

      return textResult(
        `Decisioni di ${project.name} (${rows.length}, dalla più recente):\n${rows
          .map(renderDecision)
          .join("\n")}`,
      );
    }),
};

export const readTools: ToolDef[] = [
  listProjects,
  listBacklog,
  getBacklogItem,
  listTickets,
  getTicket,
  listProposals,
  listMailProposals,
  getProjectBrief,
  listDecisions,
  ...taskTools,
];

/**
 * Registra i tool di lettura su un `McpServer`. Ogni tool è avvolto in una
 * closure che gli passa il `ctx` (client + config): l'SDK invoca la callback con
 * solo gli argomenti validati, il contesto arriva da qui.
 */
export function registerReadTools(server: McpServer, ctx: ToolContext): void {
  for (const def of readTools) {
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.inputSchema },
      // In coda alla PRIMA risposta della sessione va l'eventuale avviso sul
      // plugin Claude Code (`notices.ts`): `appendNotice` non tocca `isError`.
      // Il nostro `ToolResult` è strutturalmente un `CallToolResult` valido ma
      // non ne ha la index signature `[x: string]: unknown` (usata dall'SDK per
      // il passthrough di `_meta`): cast al boundary, gli handler restano
      // tipizzati sul `ToolResult` testabile.
      ((args: Record<string, unknown>) =>
        def.handler(args, ctx).then((result) => appendNotice(result, ctx.notice))) as Parameters<
        McpServer["registerTool"]
      >[2],
    );
  }
}
