import {
  applyClosure,
  backlogItemRequesters,
  backlogItems,
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  projectAccess,
  inOAuthScopeSql,
  projectAccessPermissionsSql,
  projectStatuses,
  projects,
  recordDecision,
  releases,
  reopenClosure,
  roles,
  tickets,
  users,
  type ClosureRejectReason,
  type ClosureSourceRef,
  type ClosureTarget,
  type Db,
} from "@stubwise/db";
import { t, type Language } from "@stubwise/i18n";
import { resolveRecipientUserIds, userIsFullAdmin } from "@stubwise/notifications";
import { parseClosureEvidenceCode, type Closure, type ClosureEvidenceKind, type ProjectPermission } from "@stubwise/shared";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { inProjects, projectIdsWithPermission, projectPermissionsFor, scopeIncludes, type ProjectScope } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import { getContentLanguage } from "../settings.js";

/**
 * Le chiusure dal lato del server (`docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §2.4, §5, §6): l'elenco per chi guarda (le card «Sembra fatta: chiudere?» e
 * il blocco «Chiuse da sole»), la conferma, «Lascia aperta» e «Riapri». Ciò che
 * cambia sulla voce lo fa lo SCRITTORE UNICO (`@stubwise/db`, `closures.ts`):
 * qui si decide CHI può, e si scrive il registro decisioni della conferma.
 *
 * ⚠️ Il registro decisioni si scrive SOLO alla conferma di una persona, da
 * template i18n (`decision.closure.*`): mai testo del modello, mai per una
 * chiusura automatica, mai per «Riapri» (`decisions-never-ai.test.ts`).
 */

type Viewer = Pick<SessionUser, "id" | "instancePermissions">;

/** Il permesso che chiude una voce nel suo progetto (per una proposta: esserne destinatario). */
const PERMISSION_OF: Record<"task" | "request", ProjectPermission> = { task: "tickets.edit", request: "backlog.edit" };

/** Quante righe al più per elenco: le card aperte e le chiuse da sole degli ultimi 7 giorni sono poche. */
const LIST_LIMIT = 200;

/** I giorni del blocco «Chiuse da sole» (design §5). */
const APPLIED_WINDOW_DAYS = 7;

/** Una condizione «nei progetti di `scope`» che non è mai `undefined` (tutti gli aperti → vero, salvo gli archiviati). */
function inScope(column: SQL | typeof closures.projectId, scope: ProjectScope): SQL {
  return inProjects(column, scope) ?? sql`true`;
}

/** Chi guarda è destinatario della proposta che la chiusura chiude (il «permesso» di una proposta della posta). */
function viewerIsProposalRecipient(viewerId: string): SQL<boolean> {
  return sql<boolean>`(${closures.targetKind} = 'email_proposal' and exists (
    select 1 from ${emailProposalRecipients} epr_v
    where epr_v.proposal_id = ${closures.targetId} and epr_v.user_id = ${viewerId}::uuid
  ))`;
}

/**
 * Gli indirizzi della mail che è la FONTE (la riga `source_ref`): mittente,
 * `to`, `cc` e la casella che l'ha ricevuta, normalizzati come
 * `normalizeAddress` di `@stubwise/notifications` (la parte fra `<>` se c'è,
 * senza spazi, minuscola). Sono gli stessi indirizzi da cui la classificazione
 * ricava `recipientIds` (`classify-v2.ts`).
 */
const sourceMailAddressesSql = sql`(
  select lower(trim(coalesce(substring(x_m.a from '<([^<>]*)>'), x_m.a))) as addr
  from ${emailMessages} src_m
  join ${googleAccounts} own_m on own_m.id = src_m.account_id
  cross join lateral unnest(array[src_m.from_address, own_m.email] || src_m.to_addresses || coalesce(src_m.cc_addresses, '{}'::text[])) as x_m(a)
  where ${closures.source} = 'email' and src_m.id = ${closures.sourceRef}
)`;

/**
 * Le persone che la card riguarda (design §2.4): l'assegnatario della task, i
 * richiedenti della richiesta, e i destinatari della mail che è la fonte —
 * gli utenti (mai l'utente di sistema) la cui email, o quella di una loro
 * casella Google, è fra {@link sourceMailAddressesSql}: la stessa regola di
 * `resolveRecipientUserIds`. Una sottoquery che restituisce `uid`.
 */
const holdersSql = sql`(
  select t_h.assignee_id as uid from ${tickets} t_h
    where ${closures.targetKind} = 'task' and t_h.id = ${closures.targetId} and t_h.assignee_id is not null
  union
  select r_h.user_id from ${backlogItemRequesters} r_h
    where ${closures.targetKind} = 'request' and r_h.item_id = ${closures.targetId}
  union
  select u_m.id from ${users} u_m
    where not u_m.is_agent and not u_m.is_api_key and u_m.email in ${sourceMailAddressesSql}
  union
  select ga_m.user_id from ${googleAccounts} ga_m
    join ${users} u_g on u_g.id = ga_m.user_id
    where not u_g.is_agent and not u_g.is_api_key and ga_m.email in ${sourceMailAddressesSql}
)`;

/** Il permesso della voce (task o richiesta) come testo SQL, per le persone della card. */
const targetPermissionSql = sql`(case when ${closures.targetKind} = 'task' then 'tickets.edit' else 'backlog.edit' end)`;

/**
 * Almeno una persona della card ha il permesso della voce nel progetto (un
 * full admin lo ha sempre, come in `userIdsWithPermission`): il pubblico del
 * gemello del worker non è vuoto. Se nessuna lo ha, la card va ai Project Lead
 * (design §2.4, scelta 6 del maintainer).
 */
const someHolderCanSql = sql<boolean>`exists (
  select 1 from ${holdersSql} h_c
  where ${userIsFullAdmin(sql`h_c.uid`)}
     or coalesce(${projectAccessPermissionsSql(closures.projectId, sql`h_c.uid`)} @> array[${targetPermissionSql}]::text[], false)
)`;

/** Chi guarda ha il preset Project Lead nel progetto della chiusura (membro esplicito o per workspace). */
function viewerIsProjectLead(viewerId: string): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${projectAccess} pa_l join ${roles} ro_l on ro_l.id = pa_l.role_id
    where pa_l.project_id = ${closures.projectId} and pa_l.user_id = ${viewerId}::uuid and ro_l.preset_key = 'project_lead'
      -- «Accedi con Stubwise» (fetta 6): col token di un'app, solo nei progetti dello scope.
      and ${inOAuthScopeSql(sql`pa_l.project_id`, sql`pa_l.user_id`)}
  )`;
}

/** I permessi di chi guarda che contano per le chiusure, come insiemi di progetti. */
interface ViewerScopes {
  ticketsEdit: ProjectScope;
  backlogEdit: ProjectScope;
}

async function viewerScopes(db: Db, viewer: Viewer): Promise<ViewerScopes> {
  const [ticketsEdit, backlogEdit] = await Promise.all([
    projectIdsWithPermission(db, viewer, "tickets.edit"),
    projectIdsWithPermission(db, viewer, "backlog.edit"),
  ]);
  return { ticketsEdit, backlogEdit };
}

/** Chi guarda ha il permesso della voce (SQL, per la WHERE dell'elenco); full admin compresi. */
function viewerCanSql(scopes: ViewerScopes): SQL {
  return sql`(
    (${closures.targetKind} = 'task' and ${inScope(closures.projectId, scopes.ticketsEdit)})
    or (${closures.targetKind} = 'request' and ${inScope(closures.projectId, scopes.backlogEdit)})
  )`;
}

/**
 * IL PUBBLICO dell'elenco (design §2.4), tutto nella WHERE prima del taglio
 * (`docs/invariants/permissions.md`):
 * - chi guarda ha il permesso della voce (`tickets.edit`, `backlog.edit`) ED
 *   è una persona della card (assegnatario, richiedente, destinatario della
 *   mail fonte: mittente, to, cc o la casella), oppure
 * - nessuna persona della card ha il permesso, e chi guarda ha il preset
 *   Project Lead nel progetto.
 * Una proposta della posta la vedono i suoi DESTINATARI
 * (`email_proposal_recipients`), gli stessi che possono riaprirla: in pratica
 * solo nel blocco «Chiuse da sole», perché una card `suggested` su una
 * proposta non nasce mai (la proposta è già una card davanti a loro).
 *
 * ⚠️ GEMELLO: `closureAudience` in `apps/worker/src/google/closures.ts` (i
 * destinatari della notifica `closure.applied`) calcola lo STESSO pubblico in
 * JS. Il server non importa dal worker né viceversa: chi cambia la regola la
 * cambia in tutt'e due. Un progetto ARCHIVIATO non ha pubblico in nessuno dei
 * due rami — né qui (anche il ripiego sui Project Lead) né nel worker. Per le
 * proposte il gemello non c'è: il worker non manda `closure.applied` per una
 * proposta (la sua card chiusa basta), e qui la vedono i destinatari.
 */
function audienceSql(viewerId: string, scopes: ViewerScopes): SQL {
  return sql`(${projectNotArchivedSql} and (
    (${closures.targetKind} = 'email_proposal' and ${viewerIsProposalRecipient(viewerId)})
    or (${closures.targetKind} <> 'email_proposal' and (
      (${viewerCanSql(scopes)} and ${viewerId}::uuid in (select uid from ${holdersSql} h_v))
      or (not ${someHolderCanSql} and ${viewerIsProjectLead(viewerId)})
    ))
  ))`;
}

/** Il progetto della chiusura non è archiviato: vale per TUTTO il pubblico, ripiego sui Project Lead compreso. */
const projectNotArchivedSql = sql<boolean>`exists (select 1 from ${projects} p_a where p_a.id = ${closures.projectId} and p_a.archived_at is null)`;

/**
 * Una card `suggested` ancora DA DECIDERE: la voce esiste ed è ancora aperta
 * (una task fuori dalla famiglia `closed`, una richiesta `new`/`refining`/
 * `ready`, una proposta da decidere) e la fonte c'è ancora (la mail non è stata
 * potata, il rilascio esiste; il backfill una riga non ce l'ha, e vale finché
 * la voce è aperta). Altrimenti la card sparisce da Decide da sola,
 * qualunque strada abbia chiuso o cancellato la voce — a mano, da un'altra
 * card, da una cancellazione, dalla potatura della posta — senza che ognuna
 * debba ricordarsi di marcarla. La riga resta `suggested` (e «Chiudi» darebbe
 * comunque 409 dalla rivalidazione); l'indice unico parziale non ne risente,
 * perché una voce chiusa non riceve card nuove.
 */
const liveSuggestionSql = sql<boolean>`(
  (${closures.targetKind} = 'task' and exists (
    select 1 from ${tickets} t_o join ${projectStatuses} s_o on s_o.id = t_o.status_id
    where t_o.id = ${closures.targetId} and s_o.family <> 'closed'))
  or (${closures.targetKind} = 'request' and exists (
    select 1 from ${backlogItems} b_o where b_o.id = ${closures.targetId} and b_o.status in ('new', 'refining', 'ready')))
  or (${closures.targetKind} = 'email_proposal' and exists (
    select 1 from ${emailProposals} p_o where p_o.id = ${closures.targetId} and p_o.status in ('classified', 'proposed')))
) and (
  (${closures.source} = 'email' and exists (select 1 from ${emailMessages} m_o where m_o.id = ${closures.sourceRef}))
  or (${closures.source} = 'release' and exists (select 1 from ${releases} r_o where r_o.id = ${closures.sourceRef}))
  or ${closures.source} = 'backfill'
)`;

/**
 * La prova di una fonte `backfill` per le viste (Decide, la storia della
 * task): il CODICE grezzo di `source_code` e, ricavati da lui, il tipo e lo
 * sha corto, che il client traduce. Per le altre fonti tutto null.
 */
export function backfillEvidence(
  source: string | null | undefined,
  code: string | null | undefined,
): { evidence: string | null; evidenceKind: ClosureEvidenceKind | null; evidenceSha: string | null } {
  if (source !== "backfill") return { evidence: null, evidenceKind: null, evidenceSha: null };
  const parsed = parseClosureEvidenceCode(code);
  return { evidence: code ?? null, evidenceKind: parsed?.kind ?? null, evidenceSha: parsed?.kind === "commit" ? parsed.sha : null };
}

/** La prova del backfill per il registro decisioni, da template: il codice grezzo solo se ignoto. */
function evidenceText(lang: Language, code: string | null): string {
  const parsed = parseClosureEvidenceCode(code);
  if (!parsed) return code ?? "";
  return parsed.kind === "commit" ? t(lang, "decision.closure.evidence.commit", { sha: parsed.sha }) : t(lang, `decision.closure.evidence.${parsed.kind}`);
}

/** Le righe della vista: la chiusura, la voce, la fonte. Una query per elenco, più due per ogni riga fra thread con fonte mail (il testo, sotto). */
async function loadViews(db: Db, viewer: Viewer, conditions: (SQL | undefined)[], order: SQL[], limit?: number): Promise<Closure[]> {
  const scopes = await viewerScopes(db, viewer);
  const query = db
    .select({
      id: closures.id,
      projectId: closures.projectId,
      projectCode: projects.code,
      targetKind: closures.targetKind,
      targetId: closures.targetId,
      source: closures.source,
      sourceRef: closures.sourceRef,
      sourceCode: closures.sourceCode,
      state: closures.state,
      auto: closures.auto,
      createdAt: closures.createdAt,
      decidedAt: closures.decidedAt,
      decidedByUserId: closures.decidedByUserId,
      reopenedAt: closures.reopenedAt,
      reopenedByUserId: closures.reopenedByUserId,
      taskNumber: tickets.number,
      taskTitle: tickets.title,
      requestNumber: backlogItems.number,
      requestTitle: backlogItems.title,
      // Il riassunto della mail, per la UI; il modello vede invece `proposalClosureTitle` (le azioni).
      proposalTitle: sql<string | null>`left(${emailProposals.classification}->>'summary', 200)`,
      fromName: emailMessages.fromName,
      fromAddress: emailMessages.fromAddress,
      receivedAt: emailMessages.receivedAt,
      excerpt: emailMessages.textExcerpt,
      toAddresses: emailMessages.toAddresses,
      ccAddresses: emailMessages.ccAddresses,
      mailbox: googleAccounts.email,
      crossThread: closures.crossThread,
      releaseCode: releases.code,
      actionIndices: closures.actionIndices,
      viewerIsRecipient: viewerIsProposalRecipient(viewer.id),
    })
    .from(closures)
    .innerJoin(projects, eq(projects.id, closures.projectId))
    .leftJoin(tickets, and(eq(closures.targetKind, "task"), eq(tickets.id, closures.targetId)))
    .leftJoin(backlogItems, and(eq(closures.targetKind, "request"), eq(backlogItems.id, closures.targetId)))
    .leftJoin(emailProposals, and(eq(closures.targetKind, "email_proposal"), eq(emailProposals.id, closures.targetId)))
    .leftJoin(emailMessages, and(eq(closures.source, "email"), eq(emailMessages.id, closures.sourceRef)))
    .leftJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .leftJoin(releases, and(eq(closures.source, "release"), eq(releases.id, closures.sourceRef)))
    .where(and(...conditions))
    .orderBy(...order);
  const rows = limit ? await query.limit(limit) : await query;

  const can = (r: (typeof rows)[number]): boolean => {
    if (r.targetKind === "email_proposal") return r.viewerIsRecipient === true;
    return scopeIncludes(r.targetKind === "task" ? scopes.ticketsEdit : scopes.backlogEdit, r.projectId);
  };
  // FRA THREAD (`cross_thread`, scelta del maintainer del 9 dic 2026) il testo
  // della mail lo vede solo chi è fra i suoi indirizzi (mittente, to, cc, la
  // casella: `resolveRecipientUserIds`, come `seemsDoneByOf`): la mail è di
  // un'altra conversazione, con altri destinatari. Due query per riga fra
  // thread con fonte mail, poche per elenco.
  const hidden = new Set<string>();
  for (const r of rows) {
    if (r.source !== "email" || !r.crossThread || !r.fromAddress) continue;
    const onMail = (await resolveRecipientUserIds(db, [r.fromAddress, ...(r.toAddresses ?? []), ...(r.ccAddresses ?? []), r.mailbox])).includes(viewer.id);
    if (!onMail) hidden.add(r.id);
  }
  return rows.map((r) => {
    const mailText = r.source === "email" && !hidden.has(r.id);
    const code =
      r.targetKind === "task" && r.taskNumber != null
        ? `${r.projectCode}-${r.taskNumber}`
        : r.targetKind === "request" && r.requestNumber != null
          ? `${r.projectCode}-R${r.requestNumber}`
          : null;
    const title = (r.targetKind === "task" ? r.taskTitle : r.targetKind === "request" ? r.requestTitle : r.proposalTitle) ?? "";
    const allowed = can(r);
    return {
      id: r.id,
      projectId: r.projectId,
      projectCode: r.projectCode,
      target: { kind: r.targetKind, id: r.targetId, code, title },
      reason: {
        source: r.source,
        fromName: mailText ? (r.fromName ?? null) : null,
        fromAddress: mailText ? (r.fromAddress ?? null) : null,
        receivedAt: r.source === "email" && r.receivedAt ? r.receivedAt.toISOString() : null,
        // Scelta 7 del maintainer: nello STESSO thread l'estratto anche a chi
        // non è destinatario, come per una proposta passata. Fra thread solo a
        // chi è sulla mail (`hidden` qui sopra); agli altri «chiusa da una mail».
        excerpt: mailText ? (r.excerpt ?? null) : null,
        releaseId: r.source === "release" ? r.sourceRef : null,
        releaseCode: r.source === "release" ? (r.sourceCode ?? r.releaseCode ?? null) : null,
        // Il backfill (design del backfill §5): la prova come CODICE, mai testo del modello; il client la traduce.
        ...backfillEvidence(r.source, r.sourceCode),
      },
      state: r.state,
      auto: r.auto,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedBy: r.decidedByUserId,
      reopenedAt: r.reopenedAt?.toISOString() ?? null,
      reopenedBy: r.reopenedByUserId,
      canDecide: r.state === "suggested" && allowed,
      // Una chiusura PER AZIONE di una proposta (0263) non si riapre dalla
      // proposta: «Riapri» sta sulle voci nate (`reopenClosure` → `not_applied`).
      canReopen: r.state === "applied" && allowed && !(r.targetKind === "email_proposal" && r.actionIndices != null),
    };
  });
}

/**
 * `GET /api/closures`: `suggested` = le card «Sembra fatta: chiudere?» ancora
 * da decidere ({@link liveSuggestionSql}), mai su una proposta della posta;
 * `applied` = il blocco «Chiuse da sole» (chiuse da SOLE negli ultimi 7
 * giorni). Il pubblico è {@link audienceSql}, nella WHERE.
 */
export async function listClosures(db: Db, viewer: Viewer, query: { state: "suggested" | "applied"; project?: string }): Promise<Closure[]> {
  const scopes = await viewerScopes(db, viewer);
  const conditions: (SQL | undefined)[] = [
    audienceSql(viewer.id, scopes),
    query.project ? eq(closures.projectId, query.project) : undefined,
  ];
  if (query.state === "suggested") {
    // Proposte superate, parte C: una riga su una PROPOSTA (un rilascio che la
    // risolve) non è una card a sé — la mostra la card della proposta
    // (`seemsDoneBy` di `mail-proposals.ts`).
    conditions.push(eq(closures.state, "suggested"), liveSuggestionSql, sql`${closures.targetKind} <> 'email_proposal'`);
    return loadViews(db, viewer, conditions, [desc(closures.createdAt), desc(closures.id)], LIST_LIMIT);
  }
  conditions.push(
    eq(closures.state, "applied"),
    eq(closures.auto, true),
    // Una proposta che ha ESEGUITO le sue azioni da sola (3 dic 2026) non sta
    // qui: è confermata, e «Riapri» sta sulle task e richieste nate chiuse, che
    // hanno le loro righe. Una proposta chiusa `ignored` (il ripiego) resta.
    sql`not (${closures.targetKind} = 'email_proposal' and ${emailProposals.status} = 'actioned')`,
    // Né una chiusura PER AZIONE di una proposta (0263), anche se poi la
    // proposta è finita `ignored`: non si riapre dalla proposta, e in elenco ci
    // sono le voci nate (`proposal:<id>`), con le loro righe (design B3).
    sql`not (${closures.targetKind} = 'email_proposal' and ${closures.actionIndices} is not null)`,
    sql`${closures.decidedAt} >= now() - make_interval(days => ${APPLIED_WINDOW_DAYS})`,
  );
  return loadViews(db, viewer, conditions, [desc(closures.decidedAt), desc(closures.id)], LIST_LIMIT);
}

/** Una chiusura per id, senza il filtro del pubblico: la risposta di una scrittura riuscita. */
async function closureView(db: Db, viewer: Viewer, id: string): Promise<Closure> {
  const [view] = await loadViews(db, viewer, [eq(closures.id, id)], [desc(closures.createdAt)]);
  return view!;
}

/** L'ultima chiusura `applied` di una voce, come la porta la vista della voce (`itemClosureSchema`), senza `canReopen`. */
export interface LatestAppliedClosure {
  id: string;
  source: "email" | "release" | "backfill";
  auto: boolean;
  closedAt: string | null;
}

/**
 * Le ultime chiusure `applied` delle voci `ids` di un tipo, in UNA query
 * (`distinct on`): per la vista della task, della richiesta e della proposta,
 * che porta «Riapri» sulla voce stessa (revisione di sicurezza, punto 2). Chi
 * chiama la mostra solo se la voce è ANCORA chiusa, e calcola `canReopen` col
 * permesso della voce (la stessa regola di {@link authorize}).
 */
export async function latestAppliedClosures(db: Db, kind: "task" | "request" | "email_proposal", ids: readonly string[]): Promise<Map<string, LatestAppliedClosure>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([closures.targetId], { targetId: closures.targetId, id: closures.id, source: closures.source, auto: closures.auto, decidedAt: closures.decidedAt })
    .from(closures)
    .where(and(eq(closures.targetKind, kind), eq(closures.state, "applied"), inArray(closures.targetId, [...ids])))
    .orderBy(closures.targetId, desc(closures.decidedAt), desc(closures.createdAt));
  return new Map(rows.map((r) => [r.targetId, { id: r.id, source: r.source, auto: r.auto, closedAt: r.decidedAt?.toISOString() ?? null }]));
}

type ClosureRow = typeof closures.$inferSelect;

/**
 * La riga e il permesso di chi chiama sulla voce. `not_found` anche per un
 * progetto che chi chiama non vede (404 come uno che non esiste); `forbidden`
 * = vede il progetto ma non ha il permesso della voce (per una proposta: non
 * ne è destinatario).
 */
async function authorize(db: Db, viewer: Viewer, id: string): Promise<{ ok: true; row: ClosureRow } | { ok: false; error: "not_found" | "forbidden" }> {
  const [row] = await db.select().from(closures).where(eq(closures.id, id));
  if (!row) return { ok: false, error: "not_found" };
  const permissions = await projectPermissionsFor(db, viewer, row.projectId);
  if (!permissions) return { ok: false, error: "not_found" };
  if (row.targetKind === "email_proposal") {
    const [recipient] = await db
      .select({ userId: emailProposalRecipients.userId })
      .from(emailProposalRecipients)
      .where(and(eq(emailProposalRecipients.proposalId, row.targetId), eq(emailProposalRecipients.userId, viewer.id)));
    return recipient ? { ok: true, row } : { ok: false, error: "forbidden" };
  }
  return permissions.has(PERMISSION_OF[row.targetKind]) ? { ok: true, row } : { ok: false, error: "forbidden" };
}

const targetOf = (row: ClosureRow): ClosureTarget => ({ kind: row.targetKind, id: row.targetId, projectId: row.projectId });
/** La fonte della riga per lo scrittore: `source_ref` c'è sempre per posta e rilasci (CHECK della 0254), mai per il backfill. */
const sourceOf = (row: ClosureRow): ClosureSourceRef =>
  row.source === "email"
    ? { kind: "email", emailMessageId: row.sourceRef! }
    : row.source === "release"
      ? { kind: "release", releaseId: row.sourceRef!, code: row.sourceCode }
      : { kind: "backfill", code: row.sourceCode };

/**
 * Il CODICE della voce per il registro, dai dati: `MEE-12`, `MEE-R3`; per una
 * proposta della posta (che un codice non ce l'ha) l'oggetto della mail, come
 * `decision.email.title`. Mai il riassunto del modello.
 */
async function decisionCode(tx: Pick<Db, "select">, row: ClosureRow, lang: Language): Promise<string> {
  if (row.targetKind === "task") {
    const [r] = await tx
      .select({ code: projects.code, number: tickets.number })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(eq(tickets.id, row.targetId));
    return r ? `${r.code}-${r.number}` : "";
  }
  if (row.targetKind === "request") {
    const [r] = await tx
      .select({ code: projects.code, number: backlogItems.number })
      .from(backlogItems)
      .innerJoin(projects, eq(projects.id, backlogItems.projectId))
      .where(eq(backlogItems.id, row.targetId));
    return r ? `${r.code}-R${r.number}` : "";
  }
  const [r] = await tx
    .select({ subject: emailMessages.subject })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .where(eq(emailProposals.id, row.targetId));
  return r?.subject ?? t(lang, "email.input.none");
}

export type ConfirmClosureResult =
  | { ok: true; closure: Closure }
  | { ok: false; error: "not_found" | "forbidden" }
  | { ok: false; error: "changed"; reason: ClosureRejectReason | "dismissed" | "suggestion_not_open" };

/**
 * «Chiudi» su una card: il permesso della voce, poi lo scrittore unico con la
 * card (`suggestionId`), che RIVALIDA dopo il lock della voce — una voce
 * cambiata nel frattempo è 409 `changed` col motivo. Nella STESSA transazione
 * la riga del registro decisioni (origine `closure`), da template.
 */
export async function confirmClosure(db: Db, viewer: Viewer, id: string): Promise<ConfirmClosureResult> {
  const auth = await authorize(db, viewer, id);
  if (!auth.ok) return auth;
  const row = auth.row;
  const lang = await getContentLanguage(db);
  const outcome = await db.transaction(async (tx) => {
    const applied = await applyClosure(tx, { target: targetOf(row), source: sourceOf(row), auto: false, actorId: viewer.id, suggestionId: row.id });
    if (!applied.ok) return applied;
    const code = await decisionCode(tx, row, lang);
    const source =
      row.source === "email"
        ? t(lang, "decision.closure.source.email")
        : row.source === "release"
          ? t(lang, "decision.closure.source.release", { release: row.sourceCode ?? "" })
          : t(lang, "decision.closure.source.backfill", { evidence: evidenceText(lang, row.sourceCode) });
    await recordDecision(tx, {
      projectId: row.projectId,
      source: "closure",
      // Idempotente: una conferma ripetuta non aggiunge una riga.
      sourceKey: `closure:${row.id}`,
      sourceRef: { closureId: row.id, targetKind: row.targetKind, targetId: row.targetId, source: row.source, sourceRef: row.sourceRef },
      ticketId: row.targetKind === "task" ? row.targetId : null,
      title: t(lang, "decision.closure.title", { code }),
      decision: t(lang, "decision.closure.decision", { code, source }),
      decidedByUserId: viewer.id,
    });
    return applied;
  });
  if (!outcome.ok) return { ok: false, error: "changed", reason: outcome.reason };
  return { ok: true, closure: await closureView(db, viewer, row.id) };
}

export type DismissClosureResult = { ok: true; closure: Closure } | { ok: false; error: "not_found" | "forbidden" | "not_suggested" };

/**
 * «Lascia aperta»: la card diventa `dismissed`, e la stessa fonte non
 * ripropone più la voce (`dismissedBySameSource` dello scrittore). Lo
 * scrittore di `@stubwise/db` non ha una funzione per questo: l'UPDATE è
 * guardato sullo stato (`suggested`), così una card già decisa non torna
 * indietro. Nessun registro: lasciare aperta non è una decisione registrata.
 */
export async function dismissClosure(db: Db, viewer: Viewer, id: string): Promise<DismissClosureResult> {
  const auth = await authorize(db, viewer, id);
  if (!auth.ok) return auth;
  const [updated] = await db
    .update(closures)
    .set({ state: "dismissed", decidedByUserId: viewer.id, decidedAt: sql`now()` })
    .where(and(eq(closures.id, id), eq(closures.state, "suggested")))
    .returning({ id: closures.id });
  if (!updated) return { ok: false, error: "not_suggested" };
  return { ok: true, closure: await closureView(db, viewer, id) };
}

export type ReopenResult = { ok: true; closure: Closure } | { ok: false; error: "not_found" | "forbidden" | "not_applied" | "changed_after" };

/**
 * «Riapri» (design §6): chi ha il permesso della voce, non solo chi l'avrebbe
 * chiusa. Lo scrittore rimette `previous` solo se nessuno ha toccato la voce
 * dopo (409 `changed_after` altrimenti). Nessun registro decisioni.
 */
export async function reopenClosureFor(db: Db, viewer: Viewer, id: string): Promise<ReopenResult> {
  const auth = await authorize(db, viewer, id);
  if (!auth.ok) return auth;
  const result = await db.transaction((tx) => reopenClosure(tx, { closureId: id, actorId: viewer.id }));
  if (!result.ok) return result;
  return { ok: true, closure: await closureView(db, viewer, id) };
}
