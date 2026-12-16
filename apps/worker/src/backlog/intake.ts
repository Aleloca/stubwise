import { backlogItemAppUrl } from "@stubwise/notifications";
import {
  backlogItemRequesters,
  backlogItems,
  backlogItemTickets,
  backlogJobs,
  comments,
  recordTicketStatusChange,
  retrieveChunksForProject,
  projects,
  tickets,
  widgetConversations,
  widgetMessages,
  users,
  type Db, ticketStatusSql, roleUpdate, openBlockerOf } from "@stubwise/db";
import { t } from "@stubwise/i18n";
import {
  isCollaboratorRequest,
  projectPermissionsOfUser,
  publishRequestCreated,
  publishSupportRequestAlert,
} from "@stubwise/notifications";
import {
  backlogRiskSchema,
  backlogUrgencySchema,
  effortSchema,
  type BacklogIntakePayload,
  type Language,
} from "@stubwise/shared";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { outputOrThrow, parseAgentJson } from "../agent/text.js";
import { getContentLanguage } from "../settings.js";
import { linkChatMessage } from "./chat-link.js";
import { backlogItemSession, backlogJobSession, sessionOption } from "../sessions/owners.js";
import type { BacklogDeps, BacklogJob } from "./poller.js";
import { buildIntakePrompt, buildMergePrompt } from "./prompts.js";
import { assertAccountAvailable, runBacklogAgent } from "./provider.js";
import { NATIVE_TOOLS } from "../agent/native-tools.js";

/**
 * INTAKE del backlog di discovery: dedup semantico + generazione della voce.
 *
 * Da un feedback (ticket deviato o idea manuale):
 *  1. risolve titolo+corpo (dal ticket o dal payload manuale);
 *  2. ne calcola l'embedding;
 *  3. cerca la voce più simile del progetto (pgvector, escluse archiviate/convertite);
 *  4. sopra `mergeThreshold` → MERGE nel documento esistente (requestCount++);
 *  5. altrimenti → NUOVA voce (retrieval RAG + run agente per titolo/documento/
 *     stime), con `similarToId` valorizzato in zona grigia (≥ similarThreshold);
 *  6. se nasce da un ticket, chiude il ticket e ci lascia un commento + link.
 *
 * FAIL-SAFE: il ticket d'origine viene chiuso SOLO dopo il successo (embedding,
 * run agente, parse, insert). Qualunque errore prima → throw: il poller riaccoda
 * (o fallisce dopo i tentativi) e il ticket RESTA aperto.
 *
 * NON-IDEMPOTENZA del retry (accettata, nessun marker di completamento): se il
 * worker crasha DOPO il commit della transazione ma PRIMA che il poller marchi il
 * job `done`, il retry ri-esegue l'intake da capo. Per un intake DA TICKET il
 * rientro è naturale (il ticket è ormai `closed` → no-op); per un intake MANUALE
 * il retry rifà l'embedding, trova la voce appena creata con similarità 1.0 e ci
 * fa MERGE sopra (requestCount gonfiato di 1, documento "integrato" con lo stesso
 * feedback). Esito benigno — nessun duplicato, solo un contatore ottimista — e la
 * finestra è minuscola: non vale un marker di completamento dedicato.
 */

/** Output JSON della PRIMA elaborazione di una voce (buildIntakePrompt). I cap
 * (title 300 come createBacklogItemSchema, document 50k) respingono un output
 * degenere/iniettato prima che finisca in DB: schema violato → parse null →
 * throw → retry. */
const intakeOutputSchema = z.object({
  title: z.string().min(1).max(300),
  document: z.string().min(1).max(50_000),
  effort: effortSchema,
  risk: backlogRiskSchema,
  riskNote: z.string().max(2000).optional(),
  urgency: backlogUrgencySchema,
});
type IntakeOutput = z.infer<typeof intakeOutputSchema>;

/** Output JSON del merge (buildMergePrompt): solo il documento aggiornato. */
const mergeOutputSchema = z.object({ document: z.string().min(1) });
type MergeOutput = z.infer<typeof mergeOutputSchema>;

/** Testo del feedback per embedding e prompt: titolo + corpo (il solo corpo se il titolo è assente). */
function feedbackText(title: string, body: string): string {
  return title ? `${title}\n\n${body}` : body;
}

/**
 * Un titolo che è l'INIZIO del corpo non è un titolo: è il segnaposto della
 * cattura dall'app, che manda i primi 300 caratteri del testo tagliati dove
 * capita (`CaptureSheet.tsx`). Passato al prompt come blocco a sé, l'agente lo
 * leggeva come un punto troncato della richiesta. Il titolo lo scrive comunque
 * l'agente, quindi qui lo si tratta come assente.
 */
function manualInput(title: string, body: string): { title: string; body: string } {
  return body.trim().startsWith(title.trim()) ? { title: "", body } : { title, body };
}

/** Il ticket d'origine, risolto quando l'intake nasce da un ticket. */
interface OriginTicket {
  id: string;
  number: number;
  title: string;
  body: string;
}

/** La voce più simile del progetto e la sua similarità (1 - distanza coseno). */
interface BestMatch {
  id: string;
  title: string;
  document: string;
  similarity: number;
}

/**
 * Voce più simile del progetto: query pgvector diretta (`<=>`) escluse le voci
 * `archived`/`converted` (un feedback su un'idea scartata deve poterne ricreare
 * una nuova) e quelle senza embedding. Il vettore è param-bindato come literal
 * `[...]::vector` (injection-safe, come in docs-retrieval.ts). Null se nessuna
 * voce candidata.
 */
async function findBestMatch(
  db: Db,
  projectId: string,
  vec: number[],
): Promise<BestMatch | null> {
  const literal = `[${vec.join(",")}]`;
  const [row] = await db
    .select({
      id: backlogItems.id,
      title: backlogItems.title,
      document: backlogItems.document,
      distance: sql<number>`(${backlogItems.embedding} <=> ${literal}::vector)`,
    })
    .from(backlogItems)
    .where(
      and(
        eq(backlogItems.projectId, projectId),
        notInArray(backlogItems.status, ["archived", "converted"]),
        sql`${backlogItems.embedding} IS NOT NULL`,
      ),
    )
    .orderBy(sql`${backlogItems.embedding} <=> ${literal}::vector`)
    .limit(1);
  if (!row) return null;
  return { id: row.id, title: row.title, document: row.document, similarity: 1 - row.distance };
}

/**
 * Aggiunge un richiedente a una voce (idempotente: PK (item, utente)). Va
 * chiamato DENTRO la transazione che crea/aggiorna la voce, sulla voce di
 * DESTINAZIONE (nel merge è quella esistente, non una nuova).
 */
export async function addRequester(tx: Db, itemId: string, userId: string): Promise<void> {
  await tx.insert(backlogItemRequesters).values({ itemId, userId }).onConflictDoNothing();
}

/**
 * MERGE: integra il nuovo feedback nel documento della voce esistente. L'embedding
 * della voce NON si ricalcola di proposito: resta rappresentativo del NUCLEO
 * dell'idea (il primo feedback che l'ha originata), così il dedup successivo
 * continua ad ancorarsi a quel nucleo invece di derivare a ogni merge. Il
 * documento e il requestCount cambiano, l'embedding no.
 */
async function mergeIntoItem(
  deps: BacklogDeps,
  jobId: string,
  projectId: string,
  item: BestMatch,
  input: { title: string; body: string },
  ticket: OriginTicket | null,
  lang: Language,
  requesterId: string | null,
): Promise<{ itemId: string; title: string }> {
  // Il merge lavora sulla voce di DESTINAZIONE: scrive nella sua sessione.
  const session = await sessionOption(deps.runner, () =>
    backlogItemSession(deps.db, { id: item.id, projectId, title: item.title }, "intake"),
  );
  const result = await runBacklogAgent(deps, projectId, "intake (merge)", (provider) =>
    deps.runner.run({
      cwd: deps.workDir,
      prompt: buildMergePrompt(item.document, feedbackText(input.title, input.body)),
      ...(deps.model !== undefined ? { model: deps.model } : {}),
      // Solo testo: nessun tool nativo (`native-tools.ts`).
      builtinTools: NATIVE_TOOLS.text,
      permissionMode: "default",
      maxTurns: 3,
      timeoutMs: deps.agentTimeoutMs,
      ...(provider !== undefined ? { provider } : {}),
      usage: { operation: "backlog_intake", projectId },
      ...session,
    }),
  );
  const parsed: MergeOutput | null = parseAgentJson(mergeOutputSchema, outputOrThrow(result, "intake (merge)"));
  if (!parsed) throw new Error("intake: output del merge non parsabile");

  await deps.db.transaction(async (tx) => {
    await tx
      .update(backlogItems)
      .set({ document: parsed.document, requestCount: sql`${backlogItems.requestCount} + 1` })
      .where(eq(backlogItems.id, item.id));
    if (ticket) {
      await closeOriginTicket(tx, ticket, item.id, item.title, lang, (blockerId) =>
        deps.logger.warn({ jobId, ticketId: ticket.id, blockerId }, "[backlog] intake: il ticket d'origine ha un bloccante aperto e resta aperto (blocco vero)"),
      );
    }
    if (requesterId) await addRequester(tx, item.id, requesterId);
    // Auto-merge: il job punta alla voce CANONICA in cui il feedback è confluito
    // (lo stesso id usato per il link del ticket), così jobId → itemId è coerente.
    await tx.update(backlogJobs).set({ resultItemId: item.id }).where(eq(backlogJobs.id, jobId));
  });
  return { itemId: item.id, title: item.title };
}

/**
 * NUOVA voce: retrieval RAG + run agente (titolo/documento/stime), insert con
 * embedding e metadati DIRETTI (le stime iniziali sono i valori di partenza, non
 * `suggested`). `similarToId` valorizzato se il best match è in zona grigia
 * (≥ similarThreshold ma < mergeThreshold).
 */
async function createNewItem(
  deps: BacklogDeps,
  jobId: string,
  projectId: string,
  input: { title: string; body: string },
  vec: number[],
  best: BestMatch | null,
  ticket: OriginTicket | null,
  lang: Language,
  requesterId: string | null,
): Promise<{ itemId: string; title: string }> {
  const chunks = await retrieveChunksForProject(
    deps.db,
    deps.embeddingClient,
    projectId,
    feedbackText(input.title, input.body),
    { logger: deps.logger },
  );
  // La voce non esiste ancora: la sessione è quella del JOB d'intake.
  const session = await sessionOption(deps.runner, () =>
    backlogJobSession(deps.db, { id: jobId, projectId }, "intake"),
  );
  const result = await runBacklogAgent(deps, projectId, "intake", (provider) =>
    deps.runner.run({
      cwd: deps.workDir,
      prompt: buildIntakePrompt(
        {
          title: input.title,
          body: input.body,
          ...(ticket ? { ticketNumber: ticket.number } : {}),
        },
        chunks,
      ),
      ...(deps.model !== undefined ? { model: deps.model } : {}),
      // Solo testo: nessun tool nativo (`native-tools.ts`).
      builtinTools: NATIVE_TOOLS.text,
      permissionMode: "default",
      maxTurns: 3,
      timeoutMs: deps.agentTimeoutMs,
      ...(provider !== undefined ? { provider } : {}),
      usage: { operation: "backlog_intake", projectId },
      ...session,
    }),
  );
  const parsed: IntakeOutput | null = parseAgentJson(
    intakeOutputSchema,
    outputOrThrow(result, "intake"),
  );
  if (!parsed) throw new Error("intake: output della generazione non parsabile");

  const similarToId = best && best.similarity >= deps.similarThreshold ? best.id : null;

  return deps.db.transaction(async (tx) => {
    // Area 8, F3 (S6): il ticket aperto da un widget porta la sua conversazione
    // di Support; la voce che ne nasce la ricorda (la provenienza della
    // richiesta). Solo alla NASCITA: una fusa in una che c'era tiene la sua.
    // Il canale `mcp`: la conversazione è arrivata con la richiesta, legata al
    // job d'intake (il payload resta `strict`).
    const [fromWidget] = ticket
      ? await tx
          .select({ conversationId: widgetMessages.conversationId })
          .from(widgetMessages)
          .where(eq(widgetMessages.ticketId, ticket.id))
          .limit(1)
      : await tx
          .select({ conversationId: widgetConversations.id })
          .from(widgetConversations)
          .where(eq(widgetConversations.intakeJobId, jobId))
          .limit(1);
    const [inserted] = await tx
      .insert(backlogItems)
      .values({
        projectId,
        ...(fromWidget ? { supportConversationId: fromWidget.conversationId } : {}),
        title: parsed.title,
        document: parsed.document,
        effort: parsed.effort,
        risk: parsed.risk,
        riskNote: parsed.riskNote ?? null,
        urgency: parsed.urgency,
        embedding: vec,
        source: ticket ? "ticket" : "manual",
        similarToId,
      })
      .returning({ id: backlogItems.id, title: backlogItems.title });
    const item = inserted!;
    if (ticket) {
      await closeOriginTicket(tx, ticket, item.id, item.title, lang, (blockerId) =>
        deps.logger.warn({ jobId, ticketId: ticket.id, blockerId }, "[backlog] intake: il ticket d'origine ha un bloccante aperto e resta aperto (blocco vero)"),
      );
    }
    if (requesterId) await addRequester(tx, item.id, requesterId);
    // Collega il job alla voce appena creata (jobId → itemId), nella stessa
    // transazione dell'insert: item e link committano insieme (atomicità).
    await tx.update(backlogJobs).set({ resultItemId: item.id }).where(eq(backlogJobs.id, jobId));
    return { itemId: item.id, title: item.title };
  });
}

/**
 * Avvisa chi gestisce il progetto che un COLLABORATORE (chi non ha
 * `project.members.manage` nel progetto: `isCollaboratorRequest`, la stessa
 * regola del server) ha chiesto qualcosa che è finito nel backlog. Va
 * chiamata DOPO il commit della transazione di `createNewItem`/
 * `mergeIntoItem`: l'avviso non deve poter far fallire (né
 * riaccodare) l'intake, e una voce non committata non va annunciata. Il
 * richiedente può venire dal payload manuale o dal ticket d'origine: qui non
 * importa. Chi gestisce i membri (o un utente sparito) non genera avviso:
 * l'avviso serve a chi altrimenti non saprebbe che un collaboratore ha chiesto.
 *
 * Non lancia mai: la lettura del richiedente è in un try/catch, e
 * `publishRequestCreated` inghiotte i propri errori. Conseguenza accettata
 * del retry non idempotente (vedi il docblock del file): un intake rifatto
 * dopo un crash successivo al commit rinotifica.
 */
async function announceRequest(
  deps: BacklogDeps,
  projectId: string,
  requesterId: string | null,
  result: { itemId: string; title: string },
  merged: boolean,
): Promise<void> {
  if (!requesterId) return;
  try {
    const [requester] = await deps.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, requesterId));
    if (!requester) return;
    // Stessa regola della creazione del ticket sul server (R14).
    if (!isCollaboratorRequest(await projectPermissionsOfUser(deps.db, requesterId, projectId))) return;
    const [project] = await deps.db
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, projectId));
    const base = (deps.publicUrl ?? "").replace(/\/+$/, "");
    await publishRequestCreated(deps.db, {
      requestKind: "backlog",
      projectId,
      projectName: project?.name ?? "",
      title: result.title,
      requesterEmail: requester.email,
      backlogItemId: result.itemId,
      merged,
      url: await backlogItemAppUrl(deps.db, base, result.itemId),
    });
  } catch (error) {
    deps.logger.warn({ err: error, projectId }, "[backlog] intake: avviso agli admin non pubblicato");
  }
}

/**
 * Chiude il ticket d'origine e lo collega alla voce. Coerente col percorso di
 * chiusura del triage (comment + status update). Dalla fase 5 la transizione
 * lascia anche un `ticket_events` `status_changed`: non esiste un kind
 * "spostato nel backlog", ma il ticket PASSA comunque a `closed`, ed è quella
 * transizione — datata, con actor null — che la timeline di progetto deve poter
 * leggere. Il link è idempotente (`onConflictDoNothing`): un merge che ri-linka
 * lo stesso ticket non esplode.
 */
async function closeOriginTicket(
  tx: Db,
  ticket: OriginTicket,
  itemId: string,
  itemTitle: string,
  lang: Language,
  onBlocked: (blockerId: string) => void,
): Promise<void> {
  // Sviluppo prodotti, fetta 2 (D4, C2; review della #220, B5): PRIMA si guarda se la chiusura può avvenire. Con un
  // bloccante aperto il ticket d'origine resta aperto, e niente commento «spostato nel backlog» né
  // legame d'origine: lo dice il log del job.
  const blocker = await openBlockerOf(tx, ticket.id);
  if (blocker) {
    onBlocked(blocker.blockerId);
    return;
  }
  await tx
    .insert(backlogItemTickets)
    .values({ itemId, ticketId: ticket.id, role: "origin" })
    .onConflictDoNothing();
  // Commento AI nella lingua dei contenuti d'istanza (come i commenti del triage).
  await tx.insert(comments).values({
    ticketId: ticket.id,
    authorType: "ai",
    body: t(lang, "comment.backlogIntake", { title: itemTitle }),
  });
  const [before] = await tx
    .select({ status: ticketStatusSql })
    .from(tickets)
    .where(eq(tickets.id, ticket.id));
  const [reached] = await tx
    .update(tickets)
    .set(roleUpdate("closed"))
    .where(eq(tickets.id, ticket.id))
    .returning({ status: ticketStatusSql });
  if (before) {
    await recordTicketStatusChange(tx, {
      ticketId: ticket.id,
      from: before.status,
      to: reached?.status ?? "closed",
      actorId: null,
    });
  }
}

/**
 * Esegue l'intake di un job del backlog (già reclamato). Su qualunque errore
 * lancia: il poller riaccoda (tentativi residui) o fallisce, e il ticket resta
 * aperto (fail-safe). Un ticket già chiuso/inesistente è un no-op (done).
 */
export async function runIntake(
  deps: BacklogDeps,
  job: BacklogJob,
  payload: BacklogIntakePayload,
): Promise<void> {
  const { db } = deps;
  const projectId = job.projectId;

  // 1. Risolvi input: da ticket o manuale.
  let input: { title: string; body: string };
  let ticket: OriginTicket | null = null;
  // Chi ha chiesto: l'autore del ticket deviato, o quello del payload manuale.
  let requesterId: string | null = null;
  if ("ticketId" in payload) {
    const [row] = await db
      .select({
        id: tickets.id,
        number: tickets.number,
        title: tickets.title,
        body: tickets.body,
        status: ticketStatusSql,
        requestedByUserId: tickets.requestedByUserId,
      })
      .from(tickets)
      .where(eq(tickets.id, payload.ticketId));
    // Ticket inesistente o già in stato terminale: niente da deviare, no-op.
    if (!row || row.status === "closed" || row.status === "done") {
      deps.logger.warn(
        { jobId: job.id, ticketId: payload.ticketId },
        "[backlog] intake: ticket inesistente o già chiuso, no-op",
      );
      return;
    }
    ticket = { id: row.id, number: row.number, title: row.title, body: row.body };
    input = { title: row.title, body: row.body };
    requesterId = row.requestedByUserId;
  } else {
    input = manualInput(payload.title, payload.body);
    requesterId = payload.requestedByUserId ?? null;
  }

  // Lingua dei contenuti generati (commento di chiusura, messaggi system),
  // risolta UNA volta per job come nel triage.
  const lang = await getContentLanguage(db);

  // L'account del run lo sceglie runBacklogAgent (providers/select.ts, classe
  // `interactive`) al momento del run: nessun account disponibile →
  // NoAccountAvailableError PRIMA di ogni scrittura, e il poller rimette il job
  // in coda restituendo il tentativo (il ticket d'origine resta aperto). Il
  // controllo economico qui sotto evita a un job in attesa di pagare embedding
  // e retrieval a ogni tick a vuoto.
  await assertAccountAvailable(deps, projectId, "intake");

  // 2. Embedding di titolo+corpo. Un fallimento lancia → retry.
  const [vec] = await deps.embeddingClient.embed([feedbackText(input.title, input.body)]);
  if (!vec) throw new Error("intake: embedding, nessun vettore restituito");

  // 3. Voce più simile del progetto.
  const best = await findBestMatch(db, projectId, vec);

  // 4/5. Merge sopra soglia, altrimenti nuova voce.
  let result: { itemId: string; title: string };
  if (best && best.similarity >= deps.mergeThreshold) {
    result = await mergeIntoItem(deps, job.id, projectId, best, input, ticket, lang, requesterId);
    await announceRequest(deps, projectId, requesterId, result, true);
  } else {
    result = await createNewItem(deps, job.id, projectId, input, vec, best, ticket, lang, requesterId);
    // Area 8, F3 (S7): una richiesta nata dal ticket di un widget si annuncia
    // (`support.request`, catalogo). Dopo il commit, come l'avviso agli admin:
    // un avviso non fa fallire l'intake. Senza conversazione legata non fa niente.
    await publishSupportRequestAlert(db, deps.publicUrl ?? null, result.itemId);
    await announceRequest(deps, projectId, requesterId, result, false);
  }

  // Nata da fuori (un'email in entrata, review della F3): la voce lo ricorda,
  // anche quando la richiesta è stata fusa in una che c'era.
  if (!("ticketId" in payload) && payload.externalOrigin) {
    await db.update(backlogItems).set({ externalOrigin: payload.externalOrigin }).where(eq(backlogItems.id, result.itemId));
  }

  // 6. «Create request» da un messaggio della Chat: «→ AUD-R7» sul messaggio,
  // anche quando la richiesta è stata fusa (il prototipo lega ciò che riceve).
  if (!("ticketId" in payload) && payload.chatMessageId) {
    try {
      await linkChatMessage(db, { messageId: payload.chatMessageId, backlogItemId: result.itemId, createdBy: requesterId });
    } catch (error) {
      deps.logger.warn({ err: error, jobId: job.id }, "[backlog] intake: legame col messaggio della Chat non scritto");
    }
  }
}
