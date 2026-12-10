import {
  agentSessionEvents,
  agentSessionInputs,
  agentSessions,
  chatChannels,
  claudeConversationProjects,
  claudeConversations,
  projects,
  repositories,
  roles,
  users,
  type Db,
  currentProjectCodes,
} from "@stubwise/db";
import { effectiveInstancePermissions } from "@stubwise/shared";
import { contextProjectIds } from "@stubwise/notifications";
import { conversationContextGroup } from "./claude-contexts-view.js";
import type { ClaudeConversationProject } from "@stubwise/shared";
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { scopeIncludes, visibleProjectIds, type ProjectScope } from "../auth/access.js";
import { CHAT_TOOL_EXTERNAL_CONTENT_ROUTES, CHAT_TOOL_UNTRUSTED_ROUTES, EXTERNAL_TICKET_SOURCES, isPrivateChatToolRead } from "../auth/chat-tool-routes.js";
import type { SessionUser } from "../auth/session.js";
import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * Le conversazioni PUBBLICHE con Claude (chat, fetta 5; piano
 * `docs/plans/2026-11-10-integrazione-claude-chat-f5-plan.md`). Il modulo
 * unico di ciò che decide il server per chi LEGGE una conversazione di un
 * altro: chi la vede, quali progetti Claude ha letto o toccato, il seguito
 * privato.
 *
 * - **Chi la vede**: l'autore; e, se è pubblica, chi ha `claude.public.view`
 *   (`publicConversationSql`, nella WHERE di `visibleTo`). Nessun altro, un
 *   full admin compreso (lo ha per costruzione, ma solo sulle pubbliche).
 * - **I progetti letti o toccati** (D2 del maintainer): li sa il SERVER. Si
 *   registrano le letture per codice o per id del token del turno e le azioni
 *   proposte (`recordConversationProjects`). A lettura si aggiungono i codici
 *   citati nelle risposte di Claude e il contesto della pagina. Mai un dato
 *   letto: solo il progetto.
 * - **Il seguito privato**: in una pubblica, il messaggio dell'autore fissa un
 *   confine (`private_from_event_id`). I lettori non ricevono nulla da lì in
 *   poi finché il turno non è finito e non ha toccato progetti nuovi; se ne
 *   ha toccati, finché l'autore non li riconferma. Si DERIVA a lettura
 *   (`holdOf`): nessun job lo scrive.
 * - **Gli eventi dei tool restano** anche per i lettori: decisione del
 *   maintainer del 10 nov 2026 (D1), con la conferma esplicita alla
 *   pubblicazione (`includesToolReads`). Non si «correggono» qui.
 */

export const PUBLIC_VIEW_PERMISSION = "claude.public.view";

type ConversationRow = typeof claudeConversations.$inferSelect;
type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Chi guarda può leggere le pubbliche (il permesso d'istanza; il full admin lo ha per costruzione). */
export function canReadPublic(viewer: { instancePermissions?: ReadonlySet<string> }): boolean {
  return viewer.instancePermissions?.has(PUBLIC_VIEW_PERMISSION) === true;
}

/** Il prossimo id d'evento: ciò che si scrive dopo ha un id maggiore o uguale. */
export async function nextEventId(db: DbOrTx): Promise<bigint> {
  const [row] = await db
    .select({ max: sql<string | null>`max(${agentSessionEvents.id})::text` })
    .from(agentSessionEvents);
  return BigInt(row?.max ?? "0") + 1n;
}

/** Registra i progetti letti o toccati (solo i nuovi: il primo evento resta quello di prima). */
export async function recordConversationProjects(db: DbOrTx, sessionId: string, projectIds: readonly string[]): Promise<void> {
  const ids = [...new Set(projectIds)];
  if (ids.length === 0) return;
  const first = await nextEventId(db);
  await db
    .insert(claudeConversationProjects)
    .values(ids.map((projectId) => ({ sessionId, projectId, firstEventId: first })))
    .onConflictDoNothing();
}

/** Un codice di task (`AUD-12`) o di richiesta (`AUD-R4`): il prefisso è il codice del progetto. */
const CODE = /\b([A-Z][A-Z0-9]{1,9})-R?\d+\b/g;

function prefixesOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(CODE)) out.add(m[1]!);
  return out;
}

async function projectIdsByCode(db: DbOrTx, codes: ReadonlySet<string>): Promise<string[]> {
  if (codes.size === 0) return [];
  // Anche un codice vecchio (alias, 10 dic 2026) cita il progetto.
  const current = [...new Set((await currentProjectCodes(db, codes)).values())];
  if (current.length === 0) return [];
  const rows = await db.select({ id: projects.id }).from(projects).where(inArray(projects.code, current));
  return rows.map((r) => r.id);
}

/** I progetti citati nelle risposte di Claude (da `from` in poi, se dato). */
async function citedProjectIds(db: DbOrTx, sessionId: string, from?: bigint): Promise<string[]> {
  const rows = await db
    .select({ data: agentSessionEvents.data })
    .from(agentSessionEvents)
    .where(
      and(
        eq(agentSessionEvents.sessionId, sessionId),
        eq(agentSessionEvents.type, "assistant_text"),
        from !== undefined ? gte(agentSessionEvents.id, from) : undefined,
      ),
    );
  const codes = new Set<string>();
  for (const r of rows) {
    const text = typeof r.data["text"] === "string" ? r.data["text"] : "";
    for (const c of prefixesOf(text)) codes.add(c);
  }
  return projectIdsByCode(db, codes);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** I progetti che l'AUTORE vede adesso (i suoi permessi d'istanza dal ruolo). */
async function authorVisibleProjects(db: DbOrTx, ownerId: string): Promise<ProjectScope> {
  const [row] = await db
    .select({ permissions: roles.permissions })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.instanceRoleId))
    .where(eq(users.id, ownerId));
  const visible = await visibleProjectIds(db as Db, {
    id: ownerId,
    instancePermissions: effectiveInstancePermissions(row?.permissions ?? []),
  });
  return visible;
}

/**
 * I progetti letti o toccati (D2): registrati, citati, il contesto; da `from`
 * in poi se dato. I codici citati e il contesto entrano SOLO se l'autore vede
 * quei progetti (review della fetta 5): un codice indovinato non deve far
 * comparire nella conferma un progetto che l'autore non vede («invisibile =
 * inesistente»), e un contesto su un progetto inesistente non deve bloccare
 * la pubblicazione. Le letture registrate dal token del turno restano senza
 * filtro: l'autore le ha davvero lette.
 */
export async function touchedProjectIds(db: DbOrTx, row: ConversationRow, from?: bigint): Promise<Set<string>> {
  const recorded = await db
    .select({ projectId: claudeConversationProjects.projectId })
    .from(claudeConversationProjects)
    .where(
      and(
        eq(claudeConversationProjects.sessionId, row.sessionId),
        from !== undefined ? gte(claudeConversationProjects.firstEventId, from) : undefined,
      ),
    );
  const out = new Set(recorded.map((r) => r.projectId));
  const derived = await citedProjectIds(db, row.sessionId, from);
  // Revisione 8–9 (I-1): i progetti di TUTTO il gruppo dei contesti, non solo
  // del primario: un contesto non primario non fa diventare pubblico un
  // progetto senza conferma (né sfugge al seguito privato).
  for (const id of await contextProjectIds(db, conversationContextGroup(row))) if (id) derived.push(id);
  if (derived.length > 0) {
    const visible = await authorVisibleProjects(db, row.ownerId);
    for (const id of derived) if (scopeIncludes(visible, id)) out.add(id);
  }
  return out;
}

/**
 * Un turno è in corso dopo `from`: un messaggio in coda, oppure l'ultimo
 * `input` senza il suo `turn_end` né `segment_end`, con la sessione ancora
 * VIVA. Un turno morto (il segmento chiuso senza `turn_end`, o il worker
 * sparito: niente heartbeat) si considera FINITO (review della fetta 5, punto
 * 7): altrimenti resterebbe trattenuto per sempre senza che l'autore lo
 * sappia. Il suo parziale è un sottoinsieme di ciò che sarebbe uscito a turno
 * finito, e se ha toccato un progetto nuovo resta comunque fermo, coi suoi
 * `heldProjects` davanti all'autore.
 */
async function turnOpen(db: DbOrTx, sessionId: string, from: bigint): Promise<boolean> {
  const [pending] = await db
    .select({ id: agentSessionInputs.id })
    .from(agentSessionInputs)
    .where(and(eq(agentSessionInputs.sessionId, sessionId), eq(agentSessionInputs.status, "pending")))
    .limit(1);
  if (pending) return true;
  const [last] = await db
    .select({ type: agentSessionEvents.type })
    .from(agentSessionEvents)
    .where(
      and(
        eq(agentSessionEvents.sessionId, sessionId),
        gte(agentSessionEvents.id, from),
        inArray(agentSessionEvents.type, ["input", "turn_end", "segment_end"]),
      ),
    )
    .orderBy(desc(agentSessionEvents.id))
    .limit(1);
  if (last?.type !== "input") return false;
  const [live] = await db
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.id, sessionId),
        sql`cardinality(${agentSessions.liveSegmentIds}) > 0`,
        sql`${agentSessions.heartbeatAt} > now() - make_interval(secs => ${LIVE_SECONDS}::int)`,
      ),
    );
  return live !== undefined;
}

/** Come `LIVE_HEARTBEAT_SECONDS` di `agent-sessions.ts` (non importato: quel modulo importa questo). */
const LIVE_SECONDS = 90;

export interface HoldState {
  /** I lettori NON ricevono gli eventi da `boundary` in poi. */
  held: boolean;
  boundary: bigint | null;
  /** I progetti del seguito non ancora confermati (per l'autore: la riconferma). */
  newProjectIds: string[];
  turnOpen: boolean;
}

const NO_HOLD: HoldState = { held: false, boundary: null, newProjectIds: [], turnOpen: false };

/** Il seguito privato di una pubblica, DERIVATO adesso. */
export async function holdOf(db: DbOrTx, row: ConversationRow): Promise<HoldState> {
  if (row.visibility !== "public" || row.privateFromEventId === null) return NO_HOLD;
  const from = row.privateFromEventId;
  const published = new Set(row.publishedProjectIds);
  const newProjectIds = [...(await touchedProjectIds(db, row, from))].filter((id) => !published.has(id));
  const open = await turnOpen(db, row.sessionId, from);
  return { held: open || newProjectIds.length > 0, boundary: from, newProjectIds, turnOpen: open };
}

/**
 * Al messaggio dell'AUTORE in una pubblica: il suo turno resta privato finché
 * non è finito (e pulito). Un confine ancora attivo non si sposta in avanti:
 * il seguito privato non torna mai pubblico da solo.
 */
export async function holdForOwnerMessage(tx: DbOrTx, sessionId: string): Promise<void> {
  const [row] = await tx.select().from(claudeConversations).where(eq(claudeConversations.sessionId, sessionId));
  if (!row || row.visibility !== "public") return;
  if (row.privateFromEventId !== null && (await holdOf(tx, row)).held) return;
  await tx
    .update(claudeConversations)
    .set({ privateFromEventId: await nextEventId(tx) })
    .where(eq(claudeConversations.sessionId, sessionId));
}

/** La conversazione di una sessione `free` (null per gli altri kind). */
export async function conversationRow(db: DbOrTx, sessionId: string): Promise<ConversationRow | null> {
  const [row] = await db.select().from(claudeConversations).where(eq(claudeConversations.sessionId, sessionId));
  return row ?? null;
}

/**
 * Il TAGLIO degli eventi per chi guarda: un lettore che non è l'autore non
 * riceve nulla da `boundary` in poi mentre il seguito è privato. `null` =
 * nessun taglio (l'autore, una privata, un seguito rilasciato).
 */
export async function readerCut(db: DbOrTx, viewerId: string, sessionId: string): Promise<bigint | null> {
  const row = await conversationRow(db, sessionId);
  if (!row || row.ownerId === viewerId) return null;
  const hold = await holdOf(db, row);
  return hold.held ? hold.boundary : null;
}

/** Chi guarda è un LETTORE (non l'autore) di questa conversazione libera. */
export async function isConversationReader(db: DbOrTx, viewerId: string, sessionId: string): Promise<boolean> {
  const row = await conversationRow(db, sessionId);
  return row !== null && row.ownerId !== viewerId;
}

/**
 * Tutti i progetti di un elenco, senza filtro di visibilità: SOLO per la
 * conferma dell'autore, che li ha letti con i suoi permessi (anche uno che nel
 * frattempo non vede più va confermato, o la pubblicazione non passerebbe mai).
 */
export async function projectViewsForAuthor(db: DbOrTx, ids: Iterable<string>): Promise<ClaudeConversationProject[]> {
  const list = [...new Set(ids)];
  if (list.length === 0) return [];
  const rows = await db
    .select({ id: projects.id, code: projects.code, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, list));
  return rows.map((r) => ({ id: r.id, code: r.code ?? "", name: r.name })).sort((a, b) => a.code.localeCompare(b.code));
}

/** I progetti nella forma di chi guarda: solo quelli che vede, con codice e nome. */
export async function projectViews(
  db: Db,
  viewer: Pick<SessionUser, "id" | "instancePermissions">,
  ids: Iterable<string>,
): Promise<ClaudeConversationProject[]> {
  const list = [...new Set(ids)];
  if (list.length === 0) return [];
  const visible = await visibleProjectIds(db, viewer);
  const allowed = list.filter((id) => scopeIncludes(visible, id));
  if (allowed.length === 0) return [];
  const rows = await db
    .select({ id: projects.id, code: projects.code, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, allowed));
  return rows
    .map((r) => ({ id: r.id, code: r.code ?? "", name: r.name }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/** La conversazione ha letture dei tool: chi legge le vedrà (D1), e il dialogo lo dice. */
export async function hasToolReads(db: DbOrTx, sessionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: agentSessionEvents.id })
    .from(agentSessionEvents)
    .where(and(eq(agentSessionEvents.sessionId, sessionId), eq(agentSessionEvents.type, "tool_use")))
    .limit(1);
  return row !== undefined;
}

/**
 * Hook `onSend` dell'app (area 5, fetta 3, decisione O): una lettura RIUSCITA
 * del token del turno su una rotta di `CHAT_TOOL_UNTRUSTED_ROUTES` segna la
 * conversazione, e da lì ogni proposta è almeno B. FAIL-CLOSED, al contrario
 * di quello dei progetti: se il segno non si scrive, l'errore fa fallire la
 * risposta e il contenuto non arriva al modello.
 */
export async function recordChatToolUntrustedRead(request: FastifyRequest, reply: FastifyReply, payload?: unknown): Promise<void> {
  const sessionId = request.user?.chatToolSessionId;
  if (sessionId === undefined || request.method !== "GET" || reply.statusCode !== 200) return;
  const route = request.routeOptions.url ?? "";
  if (!CHAT_TOOL_UNTRUSTED_ROUTES.has(route)) {
    if (!CHAT_TOOL_EXTERNAL_CONTENT_ROUTES.has(route)) return;
    if (!(await readsExternalContent(request.server.db, route, payload))) return;
  }
  await request.server.db
    .update(claudeConversations)
    .set({ untrustedReadAt: sql`coalesce(${claudeConversations.untrustedReadAt}, now())` })
    .where(eq(claudeConversations.sessionId, sessionId));
}

/** Gli id restituiti da una lettura di task o richieste: un oggetto, o `{ items }`, o un elenco. */
function idsOf(payload: unknown): string[] {
  if (typeof payload !== "string") return [];
  const body = JSON.parse(payload) as unknown;
  const rows = Array.isArray(body) ? body : body !== null && typeof body === "object" && Array.isArray((body as { items?: unknown }).items) ? (body as { items: unknown[] }).items : [body];
  return rows.map((r) => (r !== null && typeof r === "object" ? (r as { id?: unknown }).id : null)).filter((id): id is string => typeof id === "string" && UUID.test(id));
}

/**
 * Fra le task o le richieste restituite ce n'è una nata da FUORI? (review della
 * F3, decisione del maintainer). Una task: `source` esterno, o convertita da
 * una richiesta esterna. Una richiesta: un'email in entrata
 * (`external_origin`), o nata da una task esterna.
 */
async function readsExternalContent(db: Db, route: string, payload: unknown): Promise<boolean> {
  const ids = idsOf(payload);
  if (ids.length === 0) return false;
  const external = sql.raw(EXTERNAL_TICKET_SOURCES.map((s) => `'${s}'`).join(", "));
  const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const externalItem = (item: SQL) => sql`(${item}.external_origin is not null or exists (
    select 1 from backlog_item_tickets bo join tickets ot on ot.id = bo.ticket_id
    where bo.item_id = ${item}.id and bo.role = 'origin' and ot.source::text in (${external})))`;
  const rows = route.startsWith("/api/requests")
    ? await db.execute(sql`select 1 from backlog_items b where b.id in (${idList}) and ${externalItem(sql`b`)} limit 1`)
    : await db.execute(sql`select 1 from tickets t where t.id in (${idList}) and (t.source::text in (${external}) or exists (
        select 1 from backlog_item_tickets bc join backlog_items b on b.id = bc.item_id
        where bc.ticket_id = t.id and bc.role = 'converted_to' and ${externalItem(sql`b`)})) limit 1`);
  return rows.length > 0;
}

/** Le letture per codice del token del turno: il progetto sta nella risposta (`projectId`). */
const BY_CODE_ROUTES = new Set([
  "/api/tasks/by-code/:code",
  "/api/requests/by-code/:code",
  // Area 10, F1 (review I1): anche i rilasci, che non lo registravano da F1 dell'area 8.
  "/api/releases/:code",
  "/api/support/conversations/by-code/:code",
  "/api/chat/channels/:id",
  "/api/me/calendar/events/:id",
  // Area 11, F6, Task 4: una pagina della doc di prodotto per codice.
  "/api/product-pages/by-code/:code",
]);

/**
 * Area 10, F1 (review I1): i progetti di una risposta che NON li porta in
 * `projectId` alla radice. Un'automazione li ha in `automation.projectId` (una
 * generale nessuno: è una lettura personale, `isPrivateChatToolRead`); un
 * server in `projects` e `productionProjects` (tutti: chi legge una pubblica
 * deve vederli tutti, come la conferma dell'autore li elenca). I messaggi di un
 * canale non dicono il canale: il suo progetto si legge dal DB.
 */
async function projectsOfResponse(db: Db, route: string, params: Record<string, unknown>, body: unknown): Promise<string[]> {
  const b = (body ?? {}) as Record<string, unknown>;
  const uuids = (xs: unknown[]) => xs.filter((x): x is string => typeof x === "string" && UUID.test(x));
  if (BY_CODE_ROUTES.has(route)) return uuids([b["projectId"]]);
  if (route === "/api/automations/:code") return uuids([(b["automation"] as Record<string, unknown> | undefined)?.["projectId"]]);
  if (route === "/api/servers/by-code/:code") {
    const of = (k: string) => (Array.isArray(b[k]) ? (b[k] as { id?: unknown }[]).map((p) => p.id) : []);
    return uuids([...of("projects"), ...of("productionProjects")]);
  }
  // Area 10, review di F3–F8 (I2b): le letture A ELENCO registrano i progetti
  // che restituiscono, così l'autore li conferma alla pubblicazione.
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
  if (route === "/api/tasks/stalled") return uuids(rows.map((r) => (r["task"] as Record<string, unknown> | undefined)?.["projectId"]));
  if (route === "/api/projects/pulse") return uuids(rows.map((r) => r["projectId"]));
  // Area 11, F6, Task 4: i cambi della doc, progetto per progetto.
  if (route === "/api/product-changes") return uuids(Array.isArray(b["items"]) ? (b["items"] as Record<string, unknown>[]).map((r) => r["projectId"]) : []);
  if (route === "/api/me/follows") return uuids(Array.isArray(b["projectIds"]) ? (b["projectIds"] as unknown[]) : []);
  if (route === "/api/projects/archive-candidates") {
    const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as Record<string, unknown>[]) : []);
    const codes = [...list("busy").map((x) => x["code"]), ...(Array.isArray(b["notManageableCodes"]) ? (b["notManageableCodes"] as unknown[]) : [])].filter((c): c is string => typeof c === "string");
    const byCode = codes.length > 0 ? await db.select({ id: projects.id }).from(projects).where(inArray(projects.code, codes)) : [];
    return uuids([...list("candidates").map((x) => x["projectId"]), ...byCode.map((r) => r.id)]);
  }
  // Area 10, F6: le note di una PR dicono il repository, non il progetto.
  if (route === "/api/repositories/:repositoryId/pulls/:prNumber/release-notes" && typeof params["repositoryId"] === "string" && UUID.test(params["repositoryId"])) {
    const [r] = await db.select({ projectId: repositories.projectId }).from(repositories).where(eq(repositories.id, params["repositoryId"]));
    return uuids([r?.projectId]);
  }
  if (route === "/api/chat/channels/:id/messages" && typeof params["id"] === "string" && UUID.test(params["id"])) {
    const [c] = await db.select({ projectId: chatChannels.projectId }).from(chatChannels).where(eq(chatChannels.id, params["id"]));
    return uuids([c?.projectId]);
  }
  return [];
}

/**
 * Area 10, F1 (review I2): una lettura riuscita di contenuto PERSONALE segna la
 * conversazione (`private_read_at`): da lì non si pubblica. FAIL-CLOSED, come
 * `recordChatToolUntrustedRead`: se il segno non si scrive, la risposta fallisce
 * e il contenuto non arriva al modello.
 */
export async function recordChatToolPrivateRead(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const sessionId = request.user?.chatToolSessionId;
  if (sessionId === undefined || request.method !== "GET" || reply.statusCode !== 200) return;
  const route = request.routeOptions.url ?? "";
  if (!(await isPrivateChatToolRead(request.server.db, route, (request.params ?? {}) as Record<string, unknown>))) return;
  await request.server.db
    .update(claudeConversations)
    .set({ privateReadAt: sql`coalesce(${claudeConversations.privateReadAt}, now())` })
    .where(eq(claudeConversations.sessionId, sessionId));
}

/**
 * Hook `onSend` dell'app (fetta 5, D2): una lettura riuscita del token del
 * turno PER CODICE O PER ID registra il suo progetto fra quelli letti dalla
 * conversazione; così il filtro per progetto della lista delle task (anche
 * delle ferme). Dall'area 10 (review di F3–F8, I2b) anche le letture a elenco
 * che portano dati di progetto per progetto — le task ferme, il polso, i
 * seguiti, i candidati all'archivio — registrano TUTTI i progetti che
 * restituiscono, perché l'autore li confermi alla pubblicazione. Restano fuori
 * gli elenchi che non dicono niente di un progetto (progetti, persone). Mai il
 * dato letto: solo il progetto. Fail-open: un errore non tocca la risposta.
 */
export async function recordChatToolReadProjects(request: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<void> {
  const sessionId = request.user?.chatToolSessionId;
  if (sessionId === undefined || request.method !== "GET" || reply.statusCode !== 200) return;
  try {
    const route = request.routeOptions.url ?? "";
    const ids = new Set<string>();
    const params = (request.params ?? {}) as Record<string, unknown>;
    if (typeof params["projectId"] === "string" && UUID.test(params["projectId"])) ids.add(params["projectId"]);
    const query = (request.query ?? {}) as Record<string, unknown>;
    // Il filtro per progetto della lista delle task (anche quella delle ferme, area 10, F3).
    if ((route === "/api/tasks" || route === "/api/tasks/stalled") && typeof query["projectIds"] === "string") {
      for (const id of query["projectIds"].split(",")) if (UUID.test(id)) ids.add(id);
    }
    if (typeof payload === "string") {
      for (const id of await projectsOfResponse(request.server.db, route, params, JSON.parse(payload))) ids.add(id);
    }
    await recordConversationProjects(request.server.db, sessionId, [...ids]);
  } catch (error) {
    request.log.warn({ err: error }, "progetti letti dalla chat non registrati");
  }
}

/**
 * Ciò che un LETTORE sa del momento e del titolo di una pubblica (review
 * della fetta 5): l'ultima attività è quella dell'ultimo evento sotto il
 * taglio, non del seguito privato (l'ordine di «Public» non si muove col
 * seguito); e se nessun messaggio dell'autore è ancora uscito mentre il turno
 * è trattenuto, il titolo (che nasce dal primo messaggio) non esce: vuoto.
 */
export async function readerSnapshot(
  db: DbOrTx,
  row: ConversationRow,
): Promise<{ lastActivityAt: Date; titleHidden: boolean }> {
  const hold = await holdOf(db, row);
  const [last] = await db
    .select({ at: agentSessionEvents.createdAt })
    .from(agentSessionEvents)
    .where(
      and(
        eq(agentSessionEvents.sessionId, row.sessionId),
        hold.held && hold.boundary !== null ? lt(agentSessionEvents.id, hold.boundary) : undefined,
      ),
    )
    .orderBy(desc(agentSessionEvents.id))
    .limit(1);
  let titleHidden = false;
  if (hold.held && hold.boundary !== null) {
    const [released] = await db
      .select({ id: agentSessionEvents.id })
      .from(agentSessionEvents)
      .where(
        and(
          eq(agentSessionEvents.sessionId, row.sessionId),
          eq(agentSessionEvents.type, "input"),
          lt(agentSessionEvents.id, hold.boundary),
        ),
      )
      .limit(1);
    titleHidden = released === undefined;
  }
  return { lastActivityAt: last?.at ?? row.publishedAt ?? row.createdAt, titleHidden };
}
