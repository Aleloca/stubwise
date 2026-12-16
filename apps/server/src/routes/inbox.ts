import { promotePendingForTicket } from "@stubwise/notifications";
import {
  ANSWER_TEXT_MAX_CHARS,
  inboxAnswerBodySchema,
  inboxActionErrorSchema,
  inboxActionResultSchema,
  inboxActionSchema,
  inboxDecisionActionSchema,
  inboxPageSchema,
  inboxStatusSchema,
  notificationKindSchema,
  snoozeResultSchema,
  snoozeTargetSchema,
  SNOOZE_MAX_DAYS,
  unreadCountSchema,
  inboxReadAllResultSchema,
  type InboxAnswerBodyFields,
  type InboxAction,
  type InboxDecisionAction,
  type InboxItem,
} from "@stubwise/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { apiError } from "../errors.js";
import { publicUrlOrUndefined } from "../ingest/shared.js";
import {
  executeAction,
  listInbox,
  markAllRead,
  markRead,
  unreadCount,
  transitionNotification,
  type ExecuteActionResult,
  type InboxItem as ServiceInboxItem,
} from "../services/inbox.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * Rotte dell'INBOX, sotto `/api/inbox`. Sono adattatori SOTTILI su
 * `services/inbox.ts`: qui non vive nessuna regola di permesso né di stato — il
 * servizio è l'unico arbitro, perché la stessa decisione deve valere identica
 * anche presa dai bottoni di Slack (Task 10), che non passano da HTTP.
 *
 * Compiti di questo strato, e solo questi: autenticare, validare la richiesta,
 * tradurre gli errori tipizzati del servizio in status code e convertire le
 * `Date` in ISO 8601.
 *
 * FORMA DELLE ROTTE: `read`, `snooze` e `handled` hanno una rotta DEDICATA e
 * NON passano da `/actions/:action`, benché il servizio le tratti come azioni.
 * Sono igiene dell'inbox (il client le chiama continuamente, anche in massa) e
 * meritano un URL diretto con la propria risposta; `/actions/:action` resta la
 * superficie delle sole azioni DECISIONALI — `approve_plan`, `reject_plan`,
 * `relaunch` — cioè quelle che toccano un job e chiudono le notifiche di tutti.
 * Chiedere `snooze` (o `open`) da lì è un errore del client: 400 `invalid_action`.
 */

/**
 * Le sole azioni accettate da `/actions/:action`, DERIVATE dallo schema
 * condiviso: l'elenco vive in `@stubwise/shared` (dove lo legge anche il
 * client) e qui non si ripete — una lista sola, impossibile da disallineare.
 */
const DECISION_ACTIONS = new Set<InboxAction>(inboxDecisionActionSchema.options);

/** True se l'azione è decisionale (e restringe il tipo per il servizio). */
function isDecision(action: InboxAction): action is InboxDecisionAction {
  return DECISION_ACTIONS.has(action);
}

const idParamsSchema = z.object({ id: z.uuid() });

/** Risposte d'errore comuni alle azioni: mappa completa di `ExecuteActionError`. */
const actionErrorResponses = {
  400: errorSchema,
  404: errorSchema,
  // Errore standard PIÙ `handledBy`: il 409 di `already_handled` deve poter
  // dire CHI ha gestito la notifica (vedi `sendActionError`).
  409: inboxActionErrorSchema,
  ...authErrorResponses,
} as const;

/**
 * Proiezione HTTP di una riga d'inbox: gli stessi campi del servizio con le date
 * in ISO 8601. Campi elencati esplicitamente (mai lo spread della riga), come in
 * `toPatView`: quello che non è nel contratto non deve poter sfuggire.
 */
function toInboxItemView(item: ServiceInboxItem): InboxItem {
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    text: item.text,
    // Assente (non null) quando il payload non porta un URL utilizzabile.
    ...(item.url === undefined ? {} : { url: item.url }),
    actions: item.actions,
    // Assente (non null) su tutti i kind che non portano opzioni (vedi
    // `KINDS_WITH_OPTIONS`: oggi la domanda dell'agente e il pulse) e su quelli
    // il cui payload non è più leggibile.
    ...(item.question === undefined ? {} : { question: item.question }),
    // Assente (non null) su tutti i kind che non sono il pulse, e sui pulse il
    // cui payload non è leggibile o non è allineato alle opzioni.
    ...(item.pulse === undefined ? {} : { pulse: item.pulse }),
    // Assente (non null) su tutti i kind che non sono la proposta Google, e
    // sulle proposte il cui payload non è leggibile o non è allineato alle
    // opzioni (vedi `readGoogle`).
    ...(item.google === undefined ? {} : { google: item.google }),
    // `null` su ogni kind che non è una review (vedi `reviewOutcomeForItem`).
    reviewOutcome: item.reviewOutcome,
    projectId: item.projectId,
    ticketId: item.ticketId,
    taskCode: item.taskCode,
    objectGone: item.objectGone,
    alertMandatory: item.alertMandatory,
    serverCode: item.serverCode,
    undoneBy: item.undoneBy,
    memberAdded: item.memberAdded,
    // Area 4, Chat: il messaggio di una card `chat.mention`, derivato dal servizio.
    chat: item.chat ?? null,
    // Area 7: lo stato dell'esecuzione di una card `automation.*`, derivato dal servizio.
    automation: item.automation ?? null,
    // Area 11, F2: la pagina e il commento di una menzione nella doc di prodotto, derivati a lettura.
    productDoc: item.productDoc ?? null,
    // Revisione del lotto 1 della parità MCP (I2): solo sulle card `decision.requested`, derivata a lettura.
    ...(item.decisionRequest === undefined ? {} : { decisionRequest: item.decisionRequest }),
    jobId: item.jobId,
    createdAt: item.createdAt.toISOString(),
    readAt: item.readAt?.toISOString() ?? null,
    snoozedUntil: item.snoozedUntil?.toISOString() ?? null,
    handledAt: item.handledAt?.toISOString() ?? null,
    handledBy: item.handledBy,
    viaClaude: item.viaClaude,
    viaClaudeActionId: item.viaClaudeActionId,
    viaClaudeRequesterId: item.viaClaudeRequesterId,
  };
}

/**
 * Traduce l'esito negativo di `executeAction` nella risposta HTTP.
 *
 * Unico punto di mappatura per TUTTE le rotte azione: `snooze` e `handled`
 * passano dallo stesso servizio delle decisioni e possono fallire per gli
 * stessi motivi (`not_found`, `already_handled`), quindi devono rispondere
 * identico. Lo switch è esaustivo su `ExecuteActionError`: un errore nuovo nel
 * servizio non compila finché non gli si sceglie uno status.
 */
function sendActionError(
  reply: FastifyReply,
  result: Extract<ExecuteActionResult, { ok: false }>,
): FastifyReply {
  switch (result.error) {
    case "not_found":
      // Anche per la notifica di un ALTRO utente: non se ne rivela l'esistenza.
      return apiError(reply, 404, "not_found", "Notification not found");
    case "forbidden":
      return apiError(reply, 403, "forbidden", "Administrators only");
    case "invalid_action":
      return apiError(reply, 400, "invalid_action", "Action not available on this notification");
    case "already_handled":
      // 409 con `handledBy`: alla UI serve dire "l'ha già fatto X", non un
      // generico conflitto. `apiError` non veicola dati, quindi si compone qui.
      return reply.code(409).send({
        code: "already_handled",
        message: result.retired
          ? "No longer decidable: the mail classification that proposed it has been retired"
          : result.handledBy
            ? `Already handled by ${result.handledBy.email}`
            : "Already handled",
        ...(result.handledBy ? { handledBy: result.handledBy } : {}),
      });
    case "job_in_flight":
      return apiError(
        reply,
        409,
        "job_in_flight",
        `A job for this ticket is already ${result.jobStatus ?? "running"}`,
      );
    case "budget_exhausted":
      return apiError(reply, 409, "budget_exhausted", "The monthly AI budget is used up");
    case "plan_not_pending":
      return apiError(reply, 409, "plan_not_pending", "No plan pending approval");
    case "invalid_answer":
      // 400 e non 409: la risposta è malformata (indice fuori dalle opzioni,
      // testo libero non ammesso), non in conflitto con lo stato.
      return apiError(reply, 400, "invalid_answer", "Invalid answer for this question");
    case "question_not_pending":
      return apiError(reply, 409, "question_not_pending", "No question pending an answer");
    case "invalid_until":
      // L'istante dello snooze è passato o troppo lontano: richiesta da
      // correggere, non un conflitto (lo stato della card non c'entra).
      return apiError(reply, 400, "invalid_until", `Snooze until must be in the future and within ${SNOOZE_MAX_DAYS} days`);
    case "already_in_project":
      // Lo stesso 400 della rotta della posta (`/choose-project`).
      return apiError(reply, 400, "already_in_project", "This mail already has a proposal in that project");
    case "proposal_stale":
      // 409: la proposta esiste ancora sulla card ma non è più prendibile
      // (voce già convertita, archiviata o sparita). È un conflitto di stato,
      // non una richiesta malformata.
      return apiError(reply, 409, "proposal_stale", "This proposal is no longer available");
    case "target_gone":
      // 409: l'azione confermata è ancora valida come CONCETTO, ma il suo
      // referente (progetto, ticket) è sparito nelle ore fra la proposta e la
      // conferma. Stesso status di `proposal_stale`, motivo diverso: qui è il
      // bersaglio a mancare, non la proposta a essere già presa.
      return apiError(reply, 409, "target_gone", "The target of this action no longer exists");
    case "blocked_by_open":
      // Sviluppo prodotti, fetta 2 (B7): la task del lavoro ha un bloccante aperto.
      return apiError(reply, 409, "blocked_by_open", "Blocked by a task that is still open");
    case "action_failed":
      // 409: la proposta era valida e il claim è riuscito, ma l'esecuzione è
      // fallita per un imprevisto DOPO. La riga sorgente è `failed` e resta
      // riproponibile dalla pagina Posta — qui si segnala solo il fallimento.
      return apiError(reply, 409, "action_failed", "This action could not be completed");
    case "already_proposed":
      // 409: la riattribuzione non si può fare perché su quel progetto una
      // card c'è già. È un conflitto di stato vero, e va DETTO — non ingoiato
      // come se il tap non fosse mai avvenuto.
      return apiError(reply, 409, "already_proposed", "That project already has an open proposal for this email");
    case "run_not_started":
      // Riuscita a metà: il ticket c'è, il run no. 409 perché c'è qualcosa da
      // fare — aprire il ticket e lanciarlo a mano — non un errore del client
      // da correggere.
      //
      // Composto A MANO come `already_handled` e non via `apiError`: quel
      // ticket è il pezzo che serve DI PIÙ proprio qui, e deve arrivare come
      // DATO. Interpolarlo nel `message` (inglese, non contratto) costringerebbe
      // la card a estrarlo da una stringa per costruire il link.
      return reply.code(409).send({
        code: "run_not_started",
        message: "Ticket created, but the run did not start",
        ...(result.ticketId ? { ticketId: result.ticketId } : {}),
        ...(result.ticketNumber === undefined ? {} : { ticketNumber: result.ticketNumber }),
      });
  }
}

export async function inboxRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  /**
   * Pagina dell'inbox dell'utente autenticato. Il `status` di default è `open`:
   * l'inbox è la lista di ciò che resta da smaltire, gli altri stati sono viste
   * di consultazione. `text` è reso nella lingua dell'UTENTE (non in quella dei
   * contenuti): è una frase che legge lui.
   */
  app.get(
    "/",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.list", summary: "L'inbox (le notifiche) di chi chiede: le card aperte, gestite o rimandate, con le azioni disponibili.", effect: "read", tool: "list_inbox" } },
      schema: {
        querystring: z.object({
          status: inboxStatusSchema.default("open"),
          projectId: z.uuid().optional(),
          // Filtro per TIPO di evento, dallo schema condiviso: un kind fuori
          // enum è un 400 esplicito e non una lista vuota — la differenza è
          // tutto per chi debugga un client che chiede un taglio solo
          // (`?status=open&kind=project.pulse`, cioè le proposte del pulse).
          kind: notificationKindSchema.optional(),
          // Default e tetto ripetuti dal servizio (che li riapplica comunque
          // con un clamp): qui servono a rifiutare 0 o 101 con un 400 esplicito
          // invece di accettarli in silenzio e restituire un'altra dimensione.
          limit: z.coerce.number().int().min(1).max(100).default(50),
          cursor: z.string().optional(),
        }),
        response: { 200: inboxPageSchema, 400: errorSchema, ...authErrorResponses },
      },
    },
    async (request, reply) => {
      const { status, projectId, kind, limit, cursor } = request.query;
      const publicUrl = publicUrlOrUndefined(app);
      const result = await listInbox(app.db, {
        userId: request.user!.id,
        status,
        limit,
        lang: request.user!.language,
        ...(projectId ? { projectId } : {}),
        ...(kind === undefined ? {} : { kind }),
        // Il link dell'avviso di sicurezza si deriva da qui (`openUrl`).
        ...(publicUrl ? { publicUrl } : {}),
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (result.invalidCursor) {
        return apiError(reply, 400, "invalid_cursor", "Invalid pagination cursor");
      }
      return { items: result.items.map(toInboxItemView), nextCursor: result.nextCursor, total: result.total };
    },
  );

  /**
   * Numero della campanella. Lettura PURA (non riapre gli snooze scaduti, li
   * conta e basta): la SPA la interroga in polling da ogni scheda aperta.
   */
  app.get(
    "/unread-count",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.unreadCount", summary: "Il numero di notifiche non lette della tua inbox.", effect: "read" } },
      schema: {
        response: { 200: unreadCountSchema, ...authErrorResponses },
      },
    },
    async (request) => ({ count: await unreadCount(app.db, request.user!.id) }),
  );

  /**
   * «Segna tutte come lette»: `read_at` su ogni notifica non letta di chi
   * chiede, in un'unica UPDATE (`markAllRead`). I filtri facoltativi sono
   * quelli della lista (`projectId`, `kind`): senza, tutte. Non tocca lo stato:
   * letta non vuol dire gestita, le card di Decide restano. Letterale, quindi
   * registrata prima delle rotte `/:id/…`.
   */
  app.post(
    "/read-all",
    {
      config: {
        access: { kind: "user" },
        mcp: {
          action: "inbox.markAllRead",
          summary: "Segna come lette tutte le tue notifiche non lette (facoltativo: solo un progetto o un tipo). Non le archivia né le gestisce.",
          effect: "write",
        },
      },
      schema: {
        querystring: z.object({
          projectId: z.uuid().optional(),
          kind: notificationKindSchema.optional(),
        }),
        response: { 200: inboxReadAllResultSchema, 400: errorSchema, ...authErrorResponses },
      },
    },
    async (request) => {
      const { projectId, kind } = request.query;
      return markAllRead(app.db, {
        userId: request.user!.id,
        ...(projectId ? { projectId } : {}),
        ...(kind === undefined ? {} : { kind }),
      });
    },
  );

  /**
   * Segna la notifica come letta. Idempotente (`read_at` è la PRIMA apertura),
   * quindi 204 anche se lo era già: il client la chiama a ogni scroll.
   */
  app.post(
    "/:id/read",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.markRead", summary: "Segna una notifica come letta.", effect: "write" } },
      schema: {
        params: idParamsSchema,
        response: { 204: z.null(), 404: errorSchema, ...authErrorResponses },
      },
    },
    async (request, reply) => {
      const result = await markRead(app.db, {
        notificationId: request.params.id,
        userId: request.user!.id,
      });
      if (!result.ok) return apiError(reply, 404, "not_found", "Notification not found");
      return reply.code(204).send(null);
    },
  );

  // Area 9, F1 (design 1.8): «Restore», «Move to New», «segna non letta».
  for (const [path, transition, mcp] of [
    ["/:id/restore", "restore", { action: "inbox.restore", summary: "Riporta nell'inbox una notifica archiviata.", effect: "write" }],
    ["/:id/move-to-new", "move_to_new", { action: "inbox.moveToNew", summary: "Riporta una notifica fra le nuove.", effect: "write" }],
    ["/:id/unread", "unread", { action: "inbox.markUnread", summary: "Segna una notifica come non letta.", effect: "write" }],
  ] as const) {
    app.post(
      path,
      {
        config: { access: { kind: "user" }, mcp },
        schema: {
          params: idParamsSchema,
          response: { 204: z.null(), 404: errorSchema, 409: errorSchema, ...authErrorResponses },
        },
      },
      async (request, reply) => {
        const result = await transitionNotification(app.db, {
          notificationId: request.params.id,
          userId: request.user!.id,
          transition,
        });
        if (!result.ok) {
          return result.error === "not_found"
            ? apiError(reply, 404, "not_found", "Notification not found")
            : apiError(reply, 409, "invalid_state", "The card is not in a state this applies to");
        }
        return reply.code(204).send(null);
      },
    );
  }

  /**
   * Rinvia la notifica: sparisce dall'inbox aperta fino alla scadenza, che si
   * restituisce perché la UI possa dirlo ("torna fra un'ora") senza ricaricare.
   */
  app.post(
    "/:id/snooze",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.snooze", summary: "Rinvia una notifica fino a un momento: sparisce e torna alla scadenza.", effect: "write" } },
      schema: {
        params: idParamsSchema,
        body: z.object({ until: snoozeTargetSchema }),
        response: { 200: snoozeResultSchema, ...actionErrorResponses },
      },
    },
    async (request, reply) => {
      const result = await executeAction(app.db, {
        notificationId: request.params.id,
        action: "snooze",
        actor: request.user!,
        payload: { until: request.body.until },
      });
      if (!result.ok) return sendActionError(reply, result);
      return { snoozedUntil: result.snoozedUntil?.toISOString() ?? null };
    },
  );

  /**
   * Archivia la notifica. È igiene PERSONALE: chiude la sola riga di chi chiama,
   * mai le copie degli altri destinatari (quelle le chiude una decisione).
   */
  app.post(
    "/:id/handled",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.archive", summary: "Archivia una notifica (solo la tua copia).", effect: "write" } },
      schema: {
        params: idParamsSchema,
        response: { 204: z.null(), ...actionErrorResponses },
      },
    },
    async (request, reply) => {
      const result = await executeAction(app.db, {
        notificationId: request.params.id,
        action: "handled",
        actor: request.user!,
      });
      if (!result.ok) return sendActionError(reply, result);
      return reply.code(204).send(null);
    },
  );

  /**
   * Azione DECISIONALE su una notifica: approva o rifiuta il piano, rilancia il
   * job. Va a buon fine solo se il kind la offre, il ruolo la consente e lo
   * stato ATTUALE del job la ammette — tre "no" distinti, con tre status
   * diversi (400/403/409): è il servizio a stabilirli, qui si traducono.
   *
   * In caso di successo si restituiscono anche gli id delle righe il cui stato
   * è cambiato: la decisione chiude in blocco tutte le copie della stessa
   * notifica (anche di altri utenti), e la UI le aggiorna senza ricaricare.
   */
  app.post(
    "/:id/actions/:action",
    {
      config: { access: { kind: "user" }, mcp: { action: "inbox.act", summary: "Decide una card dell'inbox: le proposte del polso (answer), e i piani e le domande delle card che li portano.", effect: "write", tool: "decide_pulse_proposal", note: "I piani e le domande dell'agente hanno i loro tool (approve_plan, reject_plan, answer_agent_question), sulle rotte del ticket." } },
      schema: {
        params: idParamsSchema.extend({ action: inboxActionSchema }),
        // nullish (non optional): fastify-type-provider-zod passa `null` quando
        // la POST arriva senza corpo, e un `.optional()` puro lo rifiuterebbe.
        // `instructions` serve solo a reject_plan (diventa un commento del team);
        // `optionIndex`/`text` solo ad `answer`. Il corpo è LARGO qui — una sola
        // rotta serve quattro azioni con parametri diversi — e la forma stretta
        // della risposta (esattamente uno dei due campi) si applica sotto, solo
        // sul ramo che la riguarda.
        body: z
          .object({
            instructions: z.string().max(4000).optional(),
            optionIndex: z.number().int().nonnegative().optional(),
            // Più azioni di una proposta di posta insieme (26 set 2026): il
            // contratto stretto sta in `inboxAnswerBodySchema`; le accetta solo
            // una proposta CONDIVISA (`mail-proposals-decide.ts`), il
            // calendario per casella (`answerGoogleProposal`) le rifiuta.
            optionIndices: z.array(z.number().int().nonnegative()).max(50).optional(),
            text: z.string().max(ANSWER_TEXT_MAX_CHARS).optional(),
            // Era per `reassign_project` («Sposta su un altro progetto») della
            // posta di prima, tolta il 30 nov 2026. Resta nel body perché un
            // client vecchio può ancora mandarlo: il servizio lo RIFIUTA
            // (`invalid_answer`), non lo ignora.
            projectId: z.uuid().optional(),
          })
          .nullish(),
        response: { 200: inboxActionResultSchema, ...actionErrorResponses },
      },
    },
    async (request, reply) => {
      const { id, action } = request.params;
      // `snooze`/`handled`/`open` sono nell'enum delle azioni ma hanno la loro
      // rotta (o sono un link): da qui sono una richiesta senza senso.
      if (!isDecision(action)) {
        return apiError(reply, 400, "invalid_action", "Use the dedicated route for this action");
      }
      const instructions = request.body?.instructions;
      // La risposta a una domanda dell'agente ha un contratto suo (esattamente
      // uno fra opzione e testo), che il corpo largo della rotta non esprime:
      // si valida qui, sul solo ramo `answer`, con lo schema condiviso. Un
      // corpo che non lo rispetta è `invalid_answer` (400) come se l'avesse
      // rifiutato il servizio: per il client è lo stesso errore.
      let answer: InboxAnswerBodyFields | undefined;
      if (action === "answer") {
        const parsed = inboxAnswerBodySchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          return apiError(
            reply,
            400,
            "invalid_answer",
            "Provide exactly one of optionIndex, optionIndices or text",
          );
        }
        answer = parsed.data;
      }
      const projectId = request.body?.projectId;
      const payload = answer
        ? { answer, ...(projectId === undefined ? {} : { projectId }) }
        : instructions === undefined
          ? undefined
          : { instructions };
      // Serve ai link delle notifiche che `startRun` emette rilanciando.
      const publicUrl = publicUrlOrUndefined(app);
      const result = await executeAction(app.db, {
        notificationId: id,
        action,
        actor: request.user!,
        ...(payload ? { payload } : {}),
        ...(publicUrl ? { publicUrl } : {}),
      });
      if (!result.ok) return sendActionError(reply, result);
      // Un rifiuto senza istruzioni ha fermato il lavoro: le richieste in fila del ticket si promuovono ora.
      if (result.stoppedTicketId) {
        const ticketId = result.stoppedTicketId;
        await promotePendingForTicket(app.db, ticketId).catch((err: unknown) =>
          request.log.warn({ err, ticketId }, "inbox: promozione della pending non riuscita"),
        );
      }
      return {
        kind: result.kind,
        ...(result.jobId === undefined ? {} : { jobId: result.jobId }),
        // Solo il "Procedi" del pulse crea un ticket: sugli altri esiti i due
        // campi restano ASSENTI (non null), come `url` e `question` altrove.
        ...(result.ticketId === undefined ? {} : { ticketId: result.ticketId }),
        ...(result.ticketNumber === undefined ? {} : { ticketNumber: result.ticketNumber }),
        // Come è nato il run: la card lo dice con parole diverse (fermo sul
        // gate / pianificazione avviata) invece di promettere sempre la prima.
        ...(result.runStatus === undefined ? {} : { runStatus: result.runStatus }),
        changedNotificationIds: result.changedNotificationIds,
      };
    },
  );
}
