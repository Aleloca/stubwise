import { CLAUDE_ASSIGNED_LINE, resolveAssignee } from "./assignee.js";
import type { TicketPriority, TicketStatus, TicketType } from "@stubwise/shared";
import { z } from "zod";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { StubwiseApiError, type CreateBacklogItemParams } from "../client.js";
import { appendNotice } from "../notices.js";
import { errorResult, resolveProject, runTool, textResult } from "./shared.js";
import type { ToolContext, ToolDef, ToolResult } from "./types.js";

/** Intervallo di default tra due poll dello stato del job di backlog. */
const DEFAULT_POLL_INTERVAL_MS = 1_000;
/** Timeout complessivo di default del polling dell'intake backlog. */
const DEFAULT_POLL_TIMEOUT_MS = 120_000;
/**
 * Numero massimo di errori CONSECUTIVI di `getBacklogJob` tollerati durante il
 * polling prima di arrendersi. Un blip transitorio (StubwiseApiError, timeout di
 * rete) su un singolo tick non deve far perdere il `jobId`: la voce è GIÀ stata
 * accodata, va solo referenziata più tardi. Un tick riuscito azzera il contatore.
 */
const MAX_CONSECUTIVE_POLL_ERRORS = 3;

/** Attesa reale (default): usata in produzione, sostituita nei test. */
function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- create_ticket ----------------------------------------------------------

const createTicketInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  title: z.string().min(1).describe("Titolo del ticket."),
  body: z.string().optional().describe("Corpo/descrizione del ticket (markdown)."),
  type: z
    .enum(["bug", "feature", "task", "feedback", "review"])
    .optional()
    .describe("Tipo di ticket. Default: 'task'."),
  priority: z
    .enum(["low", "medium", "high", "urgent"])
    .optional()
    .describe("Priorità del ticket."),
  assignee: z
    .string()
    .min(1)
    .max(320)
    .optional()
    .describe("A chi assegnarlo: 'me', l'email o il nome di una persona, o «Claude»."),
  labels: z.array(z.string().trim().min(1).max(50)).max(20).optional().describe("Le etichette: al più 20, da 50 caratteri (come la rotta)."),
  taskType: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Il tipo di task del progetto, per nome o id (vedi list_task_fields): solo con type 'task' (il default)."),
};

const createTicket: ToolDef = {
  name: "create_ticket",
  description:
    "Crea un nuovo ticket in un progetto Stubwise. Risolve il progetto dallo slug 'project' o dal repo collegato. Il tipo di default è 'task'. Si può assegnare ('me', email, nome), dare le etichette e, per un 'task', un tipo di task del progetto. Ritorna number, id e l'URL del dettaglio. " +
    "Assegnarlo all'utente «Claude» avvia il lavoro come `run_ticket`: serve `runs.start`, passa dal gate del piano e spende budget.",
  inputSchema: createTicketInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;

      let assigneeId: string | undefined;
      let claude = false;
      if (typeof args.assignee === "string") {
        const a = await resolveAssignee(ctx, args.assignee);
        if (!a.ok) return errorResult(`Non creo il ticket: ${a.problem}.`);
        if (a.id !== null) assigneeId = a.id;
        claude = a.claude;
      }
      const labels = Array.isArray(args.labels) ? (args.labels as string[]) : undefined;
      const type = (args.type as TicketType | undefined) ?? "task";
      // Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): uno ATTIVO, per nome o id; vale solo su un 'task'.
      let taskTypeId: string | undefined;
      let taskTypeName: string | undefined;
      if (typeof args.taskType === "string") {
        if (type !== "task") return errorResult(`Non creo il ticket: un tipo di task vale solo con type 'task' (non '${type}').`);
        const wanted = args.taskType.trim();
        const live = (await ctx.client.listProjectTaskTypes(resolved.project.id)).filter((x) => x.archivedAt === null);
        const hit = live.find((x) => x.id === wanted || x.name.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase());
        if (!hit) return errorResult(`Non creo il ticket: tipo di task sconosciuto: ${wanted} (validi: ${live.map((x) => x.name).join(", ") || "nessuno"}).`);
        taskTypeId = hit.id;
        taskTypeName = hit.name;
      }

      const ticket = await ctx.client.createTicket({
        projectId: resolved.project.id,
        title: args.title as string,
        body: args.body as string | undefined,
        type,
        priority: args.priority as TicketPriority | undefined,
        ...(assigneeId !== undefined ? { assigneeId } : {}),
        ...(labels !== undefined ? { labels } : {}),
        ...(taskTypeId !== undefined ? { taskTypeId } : {}),
      });

      return textResult(
        `Ticket #${ticket.number} creato (id: ${ticket.id}, tipo: ${ticket.type}${taskTypeName ? ` · ${taskTypeName}` : ""}, priorità: ${ticket.priority}).${urlLine(ctx, ticket.appPath)}${claude ? `\n${CLAUDE_ASSIGNED_LINE}` : ""}`,
      );
    }),
};

// --- convert_backlog_to_ticket ----------------------------------------------

const convertBacklogInput = {
  id: z.string().uuid().describe("UUID della voce di backlog da convertire in ticket."),
};

const convertBacklogToTicket: ToolDef = {
  name: "convert_backlog_to_ticket",
  description:
    "Converte una voce di backlog (per id) in un ticket task aperto. Ritorna id e number del ticket creato, con l'URL del dettaglio. Può richiedere permessi elevati (403 se non autorizzato).",
  inputSchema: convertBacklogInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const { ticketId, ticketNumber, ticketAppPath } = await ctx.client.convertBacklogToTicket(
        args.id as string,
      );
      return textResult(
        `Voce di backlog convertita nel ticket #${ticketNumber} (id: ${ticketId}).${urlLine(ctx, ticketAppPath)}`,
      );
    }),
};

// --- set_ticket_status ------------------------------------------------------

const setTicketStatusInput = {
  id: z.string().describe("UUID del ticket."),
  // z.enum REALE con i 6 stati validi: così Claude vede i valori ammessi e lo
  // schema rifiuta uno stato fuori enum prima di arrivare all'handler.
  status: z
    .enum(["open", "triaged", "in_progress", "in_review", "done", "closed"])
    .describe("Nuovo stato del ticket."),
};

const setTicketStatus: ToolDef = {
  name: "set_ticket_status",
  description:
    "Cambia lo stato di un ticket (open, triaged, in_progress, in_review, done, closed). Ritorna conferma con il nuovo stato.",
  inputSchema: setTicketStatusInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const ticket = await ctx.client.setTicketStatus(
        args.id as string,
        args.status as TicketStatus,
      );
      return textResult(`Stato del ticket #${ticket.number} aggiornato a '${ticket.status}'.`);
    }),
};

// --- run_ticket -------------------------------------------------------------

const runTicketInput = {
  id: z.string().uuid().describe("UUID del ticket da eseguire."),
  mode: z
    .literal("ai_plan")
    .optional()
    .describe(
      "Forza triage + pianificazione AI anche se il ticket ha già un piano salvato. Omettilo per eseguire il piano salvato.",
    ),
  resume_correction_job_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Solo per RIPRENDERE una correzione ferma (budget, limite del provider): l'id del suo job, quello della card job.held in list_inbox. Con questo il server riprende QUELLA correzione, o risponde che non è più riprendibile; senza, decide dallo stato del momento.",
    ),
};

const runTicket: ToolDef = {
  name: "run_ticket",
  description:
    "Avvia l'esecuzione del ticket sul worker Stubwise (POST run-ai). Con un piano salvato (set_plan) il worker esegue direttamente quel piano; se il tuo utente è operatore il job attende l'approvazione di un maintainer prima di eseguire. Usa mode 'ai_plan' per forzare triage+pianificazione anche con piano salvato. Se il run PIANIFICA (nessun piano salvato, o mode 'ai_plan'), l'agente può fermarsi con una DOMANDA a scelta multipla: si risponde con answer_agent_question (o dall'app), e la pianificazione riprende da sola — non rilanciare run_ticket. NON serve a correggere una PR già aperta da Stubwise: ripartirebbe dal branch di default senza aggiornarla. Una PR aperta si corregge dal bottone 'Chiedi modifiche' sotto la PR, su Stubwise (web o app), oppure con il 'Request changes' della revisione sulla piattaforma (Bitbucket/GitHub), e la review AI, se chiede modifiche, ne avvia da sola un numero limitato; da qui si chiede con l'azione della correzione (find_actions «correzione»), mai con run_ticket. Con una correzione ferma (budget, limite del provider) non rilanciare run_ticket alla cieca: questo tool non dice QUALE correzione riprendere, quindi il server decide dallo stato del momento — riprende la correzione se è ancora l'ultimo job, ma se nel frattempo è stata annullata o chiusa avvia un fix nuovo dal branch di default. Si riprende col bottone 'Riprendi la correzione' sul ticket o da qui con run_ticket e resume_correction_job_id (l'id del job della correzione, dalla card job.held di list_inbox): così il server riprende QUELLA correzione e non avvia un fix nuovo; a budget esaurito la riprende solo un maintainer. Sui ticket di tipo review (la review di una PR aperta da una persona o da un altro strumento) run_ticket è RIFIUTATO (409 review_ticket_not_runnable): un fix ripartirebbe dal branch di default senza toccare quella PR. Per far correggere a Stubwise una PR aperta da altri, un maintainer la ADOTTA dal ticket di review, su Stubwise (web o app), col bottone 'Fai correggere a Stubwise' o con la sua azione (find_actions «adotta»); da lì le correzioni seguono il ciclo solito.",
  inputSchema: runTicketInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const id = args.id as string;
      // Il link della task nella nuova app lo dà il server (`appPath`); se il
      // ticket non si legge, il messaggio resta senza URL.
      const url = urlLine(ctx, await Promise.resolve().then(() => ctx.client.getTicket(id)).then((t) => t?.appPath, () => undefined));

      let result: Awaited<ReturnType<typeof ctx.client.runTicket>>;
      try {
        result = await ctx.client.runTicket(id, {
          ...(args.mode ? { mode: args.mode as "ai_plan" } : {}),
          ...(args.resume_correction_job_id ? { resumeCorrectionJobId: args.resume_correction_job_id as string } : {}),
        });
      } catch (err) {
        // Il 409 è l'esito ATTESO più frequente (doppio avvio): il messaggio del
        // server porta lo stato del job in volo, ma da solo non dice cosa fare →
        // lo incorniciamo. Gli altri errori (403/404/rete) hanno già un messaggio
        // parlante da `toApiError`: li lasciamo a `runTool`.
        // Un ticket di REVIEW non si lavora con un fix (8 ott 2026): non è un
        // job in corso, e incorniciarlo così manderebbe ad aspettare qualcosa
        // che non arriverà mai.
        if (err instanceof StubwiseApiError && err.code === "review_ticket_not_runnable") {
          return errorResult(
            `Questo è un ticket di review (la review di una PR aperta da altri): run_ticket non lo esegue. Per far correggere a Stubwise quella PR, un maintainer la adotta dal ticket, su Stubwise (web o app), col bottone 'Fai correggere a Stubwise' o, da qui, con la sua azione (find_actions «adotta»).${url}`,
          );
        }
        if (err instanceof StubwiseApiError && err.status === 409) {
          return errorResult(
            `C'è già un job in corso per questo ticket: ${err.message}. Attendi che finisca (o, se è in attesa di approvazione del piano, che chi ha plans.approve lo approvi: approve_plan) oppure controlla il ticket.${url}`,
          );
        }
        throw err;
      }

      if (result.status === "awaiting_plan_approval") {
        return textResult(
          `Job creato in attesa di approvazione del piano (job ${result.jobId}): serve l'approvazione di chi ha plans.approve nel progetto (approve_plan, anche da qui). Dopo l'approvazione l'esecuzione parte automaticamente: non rilanciare run_ticket.${url}`,
        );
      }
      // Il tool non sa se questo run pianifica (dipende dal piano salvato sul
      // ticket): la nota sulla domanda è quindi CONDIZIONALE. Sta qui e non solo
      // nella description perché è dopo il lancio che una sessione sarebbe
      // tentata di rilanciare `run_ticket` vedendo il job fermo.
      return textResult(
        `Esecuzione avviata sul ticket (job ${result.jobId}): il worker la prenderà in carico a breve. ` +
          `Se il run include una pianificazione, l'agente può fermarsi con una domanda: si risponde con answer_agent_question (o dall'app) e l'esecuzione riprende da sola, senza rilanciare run_ticket. ` +
          `Segui l'avanzamento:${url}`,
      );
    }),
};

// --- create_backlog_item (con POLLING dell'intake) --------------------------

/**
 * Tolleranza sul confronto fra l'orologio locale (istante dell'invio) e quello
 * del server (`createdAt` della voce): una voce si considera FUSA solo se è
 * nata più di un minuto prima dell'invio. Un orologio locale avanti di qualche
 * secondo non deve far dire «unita a una già aperta» a una voce appena creata.
 */
const MERGE_CLOCK_TOLERANCE_MS = 60_000;

/**
 * Frase da mostrare quando l'intake ha fuso la richiesta in una voce già
 * aperta (`resultItemId` punta a una voce nata prima dell'invio), o `null`.
 * Fail-open: se la voce non si legge, nessuna frase (la voce c'è comunque).
 */
async function mergedNote(
  ctx: ToolContext,
  itemId: string,
  sentAt: number,
): Promise<string | null> {
  try {
    const item = await ctx.client.getBacklogItem(itemId);
    const createdAt = item ? Date.parse(item.createdAt) : Number.NaN;
    // Segnale del SERVER prima di tutto: una voce nuova nasce con
    // `requestCount` 1, una fusione lo incrementa. Il confronto delle date
    // (orologio locale contro orologio del server) da solo darebbe un falso
    // «unita» a ogni voce nuova su una macchina con l'orologio avanti.
    if (!item || (item.requestCount ?? 1) <= 1) return null;
    if (Number.isNaN(createdAt) || createdAt >= sentAt - MERGE_CLOCK_TOLERANCE_MS) return null;
    return `Da dire all'utente: la tua richiesta è stata unita a una simile già aperta: «${item.title}». La ritrovi comunque fra le tue richieste.`;
  } catch {
    return null;
  }
}

const createBacklogItemInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  title: z.string().min(1).describe("Titolo della voce di backlog."),
  body: z.string().min(1).describe("Contenuto/descrizione della voce di backlog (markdown)."),
  conversation: z
    .array(
      z.object({
        from: z.enum(["customer", "assistant"]).describe("«customer»: l'utente che chiede; «assistant»: le tue risposte."),
        text: z.string().min(1).max(4000),
      }),
    )
    .max(100)
    .optional()
    .describe(
      "La conversazione con l'utente che ha portato alla richiesta, in ordine: viene allegata alla richiesta e il team la legge, e può rispondere (l'utente vede le risposte con my_requests). Le sue parole come le ha scritte.",
    ),
};

const createBacklogItem: ToolDef = {
  name: "create_backlog_item",
  description:
    "Crea una voce nel backlog di discovery di un progetto da FEEDBACK o IDEE GREZZE e ne segue l'elaborazione (intake asincrono). ATTENZIONE: l'intake AI SINTETIZZA/RIASSUME il testo in un documento conciso — NON lo conserva verbatim. Per un DESIGN GIÀ PRONTO usa invece create_backlog_from_design (che lo salva verbatim). Risolve il progetto dallo slug 'project' o dal repo collegato. In caso di successo ritorna l'id della voce e l'URL, da referenziare nel frontmatter del documento. Se l'elaborazione non termina entro il timeout, ritorna 'accodata, in corso' (non è un errore): puoi procedere e aggiungere il riferimento più tardi. Se il progetto non usa il backlog, apre invece un ticket di tipo 'feature' e lo dice; se l'intake fonde la richiesta in una voce già aperta, la risposta lo dice col titolo di quella voce.",
  inputSchema: createBacklogItemInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;

      // Progetto col backlog spento: le richieste diventano un ticket `feature`,
      // così finiscono dove il maintainer guarda (design 2026-10-19). Solo con
      // `false` esplicito: un server che non manda il campo resta sul backlog.
      if (resolved.project.backlogEnabled === false) {
        const ticket = await ctx.client.createTicket({
          projectId: resolved.project.id,
          title: args.title as string,
          body: args.body as string,
          type: "feature",
        });
        return textResult(
          `Il progetto ${resolved.project.name} non usa il backlog: la richiesta è stata aperta come ticket #${ticket.number} (richiesta di funzionalità, id: ${ticket.id}).${urlLine(ctx, ticket.appPath)}`,
        );
      }

      // Istante dell'invio: una voce risultante creata PRIMA vuol dire che
      // l'intake ha fuso la richiesta in una già aperta (vedi `mergedNote`).
      const sentAt = Date.now();
      const conversation = args.conversation as CreateBacklogItemParams["conversation"];
      const { jobId } = await ctx.client.createBacklogItem({
        projectId: resolved.project.id,
        title: args.title as string,
        body: args.body as string,
        ...(conversation && conversation.length > 0 ? { conversation } : {}),
      });

      const sleep = ctx.sleep ?? realSleep;
      // Guard su `intervalMs`: un valore 0 (config solo-test) non deve mai
      // avanzare l'elapsed a passi nulli → loop infinito. Min 1ms.
      const interval = Math.max(1, ctx.pollOptions?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS);
      const timeoutMs = ctx.pollOptions?.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;

      // Polling a intervallo fisso. `elapsedMs` è un BUDGET di attese/poll: accumula
      // solo `interval` a ogni attesa (NON il wall-clock, quindi NON il tempo reale
      // delle round-trip HTTP). È deterministico per i test (uno `sleep` iniettato
      // che risolve subito forza il timeout con un `timeoutMs` piccolo e zero attese
      // reali), ma NON è un limite wall-clock stretto: con API lente la durata reale
      // del polling può superare il `timeoutMs` nominale.
      let elapsedMs = 0;
      // Errori di rete CONSECUTIVI su `getBacklogJob`. Non fanno perdere il jobId:
      // sotto soglia si continua (il tick successivo può risolvere il blip),
      // superata la soglia si esce con un esito PENDING non-eccezionale.
      let consecutiveErrors = 0;
      for (;;) {
        let job: Awaited<ReturnType<typeof ctx.client.getBacklogJob>>;
        try {
          job = await ctx.client.getBacklogJob(jobId);
          // Tick riuscito: un eventuale blip precedente è rientrato.
          consecutiveErrors = 0;
        } catch {
          // Blip transitorio (rete, StubwiseApiError): NON propagare — la voce è
          // già stata accodata, l'eccezione qui farebbe perdere il jobId a Claude.
          consecutiveErrors += 1;
          if (consecutiveErrors > MAX_CONSECUTIVE_POLL_ERRORS) {
            // Troppi errori di fila: smetti di fare polling, ma NON è un errore
            // fatale. Restituisci l'esito PENDING con il jobId così Claude può
            // referenziare la voce più tardi.
            return textResult(
              `Voce accodata (job ${jobId}), elaborazione ancora in corso: il riferimento andrà aggiunto più tardi. (verifica dello stato non riuscita)`,
            );
          }
          // Sotto soglia: aspetta e riprova, consumando comunque il budget.
          if (elapsedMs + interval > timeoutMs) {
            return textResult(
              `Voce accodata (job ${jobId}), elaborazione ancora in corso: il riferimento andrà aggiunto più tardi.`,
            );
          }
          await sleep(interval);
          elapsedMs += interval;
          continue;
        }

        if (job.status === "done") {
          // resultItemId è l'id della voce elaborata; in caso di auto-merge con
          // una voce simile esistente è l'id CANONICO di quella voce — resta il
          // riferimento corretto da usare, senza rami speciali.
          if (!job.resultItemId) {
            return errorResult(
              `Elaborazione della voce di backlog completata ma senza id risultante (job ${jobId}).`,
            );
          }
          const merged = await mergedNote(ctx, job.resultItemId, sentAt);
          return textResult(
            `Voce di backlog elaborata (id: ${job.resultItemId}).${urlLine(ctx, job.resultItemAppPath)}\n${merged ? `${merged}\n` : ""}Puoi inserire questo riferimento nel frontmatter del documento. Se l'intake l'ha fusa con una voce esistente, l'id è quello canonico da referenziare.`,
          );
        }

        if (job.status === "failed") {
          return errorResult(
            `L'elaborazione della voce di backlog è fallita: ${job.error ?? "errore sconosciuto"}`,
          );
        }

        // queued | running: continua a fare polling finché non scade il timeout.
        if (elapsedMs + interval > timeoutMs) {
          // Timeout: NON è un errore fatale. La voce è accodata; Claude può
          // procedere (committare il doc) e aggiungere il riferimento più tardi.
          return textResult(
            `Voce accodata (job ${jobId}), elaborazione ancora in corso: il riferimento andrà aggiunto più tardi.`,
          );
        }

        await sleep(interval);
        elapsedMs += interval;
      }
    }),
};

// --- create_backlog_from_design ---------------------------------------------

const createBacklogFromDesignInput = {
  project: z
    .string()
    .optional()
    .describe("Slug del progetto. Se omesso, usa il progetto collegato al repo corrente."),
  title: z.string().min(1).describe("Titolo della voce di backlog."),
  // Limite allineato al design lato server (max ~200k caratteri); literal inline
  // per NON reintrodurre un import runtime dal package shared nel bundle MCP.
  design: z
    .string()
    .max(200_000)
    .describe("Design doc completo (markdown), salvato verbatim (max ~200k caratteri)."),
};

const createBacklogFromDesign: ToolDef = {
  name: "create_backlog_from_design",
  description:
    "Crea una NUOVA voce di backlog da un design doc GIÀ COMPLETO: salva il design VERBATIM come corpo della voce e usa l'AI solo per stimare i metadati. Usa QUESTO quando hai già un design finito. NON usare create_backlog_item (che è per feedback/idee grezze e li RIASSUME con l'AI, appiattendo un design pronto). Risolve il progetto dallo slug 'project' o dal repo collegato. Ritorna l'id della voce e l'URL del dettaglio.",
  inputSchema: createBacklogFromDesignInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const resolved = await resolveProject(args.project as string | undefined, ctx);
      if (!resolved.ok) return resolved.result;

      const { itemId, url } = await ctx.client.createBacklogFromDesign(
        resolved.project.id,
        args.title as string,
        args.design as string,
      );
      return textResult(
        `Voce di backlog creata dal design (id: ${itemId}).\nURL: ${url}\nIl design è stato salvato verbatim; i metadati verranno stimati dall'AI.`,
      );
    }),
};

/**
 * La riga «URL:» col link della nuova app: il percorso che dà il server
 * (`appPath`, `app-links` lato server) sulla `baseUrl` di questo client. Un
 * server di prima non lo manda: niente riga, mai un percorso del web vecchio.
 */
function urlLine(ctx: { config: { baseUrl: string } }, appPath: string | undefined): string {
  return appPath ? `\nURL: ${ctx.config.baseUrl.replace(/\/+$/, "")}${appPath}` : "";
}

// --- design / piano (backlog e ticket) --------------------------------------
//
// Quattro tool che collegano un DESIGN doc o un PIANO di implementazione a una
// voce di backlog o a un ticket, per id. `target` sceglie la risorsa. Operano su
// un id specifico → nessun resolveProject. L'URL nel messaggio è quello della
// nuova app (`appPath` del dettaglio che il server risponde).

const setContentInput = {
  target: z.enum(["backlog", "ticket"]).describe("Risorsa su cui operare: 'backlog' o 'ticket'."),
  id: z.string().uuid().describe("UUID della voce di backlog o del ticket."),
  // Limite allineato a setContentSchema lato server (max ~200k caratteri); tenuto
  // come literal inline per NON reintrodurre un import runtime dal package shared
  // nel bundle MCP.
  content: z
    .string()
    .max(200_000)
    .describe("Contenuto markdown da salvare (max ~200k caratteri)."),
};

const targetIdInput = {
  target: z.enum(["backlog", "ticket"]).describe("Risorsa su cui operare: 'backlog' o 'ticket'."),
  id: z.string().uuid().describe("UUID della voce di backlog o del ticket."),
};

const setDesign: ToolDef = {
  name: "set_design",
  description:
    "Sostituisce il corpo VERBATIM di una voce di backlog o di un ticket GIÀ ESISTENTE (per id) con 'content', preservando (una sola volta) il testo originale come origine ripristinabile. Funziona anche su una voce appena creata. Usalo per allineare la descrizione di una risorsa esistente a un design rifinito; per CREARE una nuova voce da un design usa invece create_backlog_from_design. 'target' è 'backlog' o 'ticket'. Il contenuto ha un limite massimo di ~200k caratteri.",
  inputSchema: setContentInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const target = args.target as "backlog" | "ticket";
      const id = args.id as string;
      const detail = await ctx.client.setDesign(target, id, args.content as string);
      return textResult(
        `Design aggiornato su ${target} ${id}.${urlLine(ctx, detail?.appPath)}`,
      );
    }),
};

const deleteDesign: ToolDef = {
  name: "delete_design",
  description:
    "Rimuove il design collegato a una voce di backlog o a un ticket: RIPRISTINA il corpo originale preservato. Fallisce (404) se non c'è alcun design attivo. 'target' è 'backlog' o 'ticket'.",
  inputSchema: targetIdInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const target = args.target as "backlog" | "ticket";
      const id = args.id as string;
      const detail = await ctx.client.deleteDesign(target, id);
      return textResult(
        `Design rimosso da ${target} ${id} (corpo d'origine ripristinato).${urlLine(ctx, detail?.appPath)}`,
      );
    }),
};

const setPlan: ToolDef = {
  name: "set_plan",
  description:
    "Salva o aggiorna il piano di implementazione (markdown) di una voce di backlog o di un ticket. Usalo per allegare i passi tecnici pianificati. 'target' è 'backlog' o 'ticket'. Il contenuto ha un limite massimo di ~200k caratteri.",
  inputSchema: setContentInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const target = args.target as "backlog" | "ticket";
      const id = args.id as string;
      const detail = await ctx.client.setPlan(target, id, args.content as string);
      return textResult(
        `Piano di implementazione aggiornato su ${target} ${id}.${urlLine(ctx, detail?.appPath)}`,
      );
    }),
};

const deletePlan: ToolDef = {
  name: "delete_plan",
  description:
    "Azzera il piano di implementazione di una voce di backlog o di un ticket. 'target' è 'backlog' o 'ticket'.",
  inputSchema: targetIdInput,
  handler: (args, ctx): Promise<ToolResult> =>
    runTool(async () => {
      const target = args.target as "backlog" | "ticket";
      const id = args.id as string;
      const detail = await ctx.client.deletePlan(target, id);
      return textResult(
        `Piano di implementazione rimosso da ${target} ${id}.${urlLine(ctx, detail?.appPath)}`,
      );
    }),
};

/** Tutti i tool di scrittura, nell'ordine di registrazione. */
export const writeTools: ToolDef[] = [
  createTicket,
  convertBacklogToTicket,
  setTicketStatus,
  runTicket,
  createBacklogItem,
  createBacklogFromDesign,
  setDesign,
  deleteDesign,
  setPlan,
  deletePlan,
];

/**
 * Registra i tool di scrittura su un `McpServer`. Stessa forma di
 * `registerReadTools`: ogni tool è avvolto in una closure che gli passa il
 * `ctx` (client + config + eventuale sleep/pollOptions).
 */
export function registerWriteTools(server: McpServer, ctx: ToolContext): void {
  for (const def of writeTools) {
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.inputSchema },
      // Vedi nota in registerReadTools: cast al boundary dell'SDK, gli handler
      // restano tipizzati sul `ToolResult` testabile.
      ((args: Record<string, unknown>) =>
        def.handler(args, ctx).then((result) => appendNotice(result, ctx.notice))) as Parameters<
        McpServer["registerTool"]
      >[2],
    );
  }
}
