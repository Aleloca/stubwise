import { closures, emailMessages, googleAccounts, releases, type Db } from "@stubwise/db";
import { resolveRecipientUserIds } from "@stubwise/notifications";
import type { MailProposalSource } from "@stubwise/shared";
import { and, eq, inArray, or, sql } from "drizzle-orm";

/**
 * DATE E FONTI di una proposta della posta (10 dic 2026, richiesta del
 * maintainer; `docs/invariants/mail-calendar.md`, «Date e fonti»).
 *
 * Tutto si DERIVA a lettura (CLAUDE.md, «I campi che un client legge su una
 * card di inbox si DERIVANO A LETTURA»): una card vecchia ha date e fonti
 * senza riscrivere niente. Il caricatore è per PAGINA, non per card: quattro
 * query per tutte le proposte (la catena delle superate, le righe `closures`,
 * i messaggi con la copia di chi guarda, i rilasci), più le due di
 * `resolveRecipientUserIds` per ogni mail di un ALTRO thread (poche).
 *
 * - **Creata** (`chainCreatedAt`; `createdAt` della vista resta la riga, che
 *   ordina «Da decidere») = la nascita della CATENA: una riproposta (`integrates`/
 *   `replaces`, `classify-v2.ts`) non riscrive la proposta, ne fa nascere una
 *   nuova con `classification.supersedesProposalIds`. Si risale la catena
 *   nello STESSO progetto, al più {@link CHAIN_MAX_DEPTH} passaggi.
 * - **Aggiornata** = l'ultima modifica VERA: la nascita di questa se ne supera
 *   altre, gli `at` di `auto_done`, la `decided_at` delle chiusure `applied`
 *   della proposta. Un «Sembra fatta» (`suggested`) è una fonte ma non cambia
 *   la proposta; le modifiche dei campi («Edit») non si salvano prima della
 *   decisione, e una decisione ha già la sua data.
 * - **Privacy**: le regole delle chiusure (`docs/invariants/closures.md`). Una
 *   mail di un ALTRO thread (riga con `cross_thread`) mostra mittente e
 *   oggetto solo a chi è fra i suoi indirizzi; nello stesso thread a chiunque
 *   veda la proposta (Scelta 7). Mai il corpo. Il link (`thread`,
 *   `messageId`) è la COPIA di chi guarda: senza una sua copia, niente link.
 */

/** Il tetto della catena delle superate: una catena più lunga si ferma qui (non è un errore). */
export const CHAIN_MAX_DEPTH = 20;

export interface SourceProposal {
  id: string;
  projectId: string;
  emailMessageId: string;
  createdAt: Date;
  autoDone: readonly { index: number; byEmailMessageId: string; at: string; closureId: string | null }[] | null;
  /** Ancora da decidere (`classified`/`proposed`): solo allora un «Sembra fatta» è una fonte, come `seemsDoneByOf`. */
  open: boolean;
  /**
   * Chi guarda è fra i DESTINATARI (`email_proposal_recipients`). La Scelta 7
   * vale per loro: un non destinatario (una proposta PASSATA, un full admin)
   * vede mittente e oggetto di una fonte solo se è fra gli indirizzi di
   * quella mail (`docs/invariants/mail-calendar.md`, `mailbox_owner` non
   * include mai gli admin).
   */
  viewerIsRecipient: boolean;
}

export interface ProposalDates {
  /** La nascita della catena delle superate; null se questa non ne supera nessuna. */
  chainCreatedAt: string | null;
  updatedAt: string | null;
  sources: MailProposalSource[];
}

type MailRow = {
  id: string;
  accountId: string;
  threadId: string;
  key: string;
  fromName: string | null;
  fromAddress: string;
  subject: string | null;
  receivedAt: Date;
  toAddresses: string[] | null;
  ccAddresses: string[] | null;
  mailbox: string | null;
};

/** Le date e le fonti delle proposte `proposals`, viste da `viewerId`. */
export async function proposalSourcesOf(db: Db, proposals: readonly SourceProposal[], viewerId: string): Promise<Map<string, ProposalDates>> {
  const out = new Map<string, ProposalDates>();
  if (proposals.length === 0) return out;
  const ids = proposals.map((p) => p.id);

  // 1. La catena delle superate, stesso progetto, al più CHAIN_MAX_DEPTH passaggi.
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  type ChainRow = { root_id: string; id: string; created_ms: number | string; email_message_id: string; depth: number };
  const chain = (await db.execute<ChainRow>(sql`
      with recursive chain(root_id, id, project_id, created_at, email_message_id, classification, depth) as (
        select p.id, p.id, p.project_id, p.created_at, p.email_message_id, p.classification, 0
        from email_proposals p where p.id in (${idList})
        union all
        select c.root_id, q.id, q.project_id, q.created_at, q.email_message_id, q.classification, c.depth + 1
        from chain c
        cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(c.classification->'supersedesProposalIds') = 'array' then c.classification->'supersedesProposalIds' else '[]'::jsonb end
        ) as s(pid)
        join email_proposals q on q.id::text = s.pid and q.project_id = c.project_id
        where c.depth < ${CHAIN_MAX_DEPTH}
      )
      select root_id, id, (extract(epoch from created_at) * 1000)::float8 as created_ms, email_message_id, depth from chain where depth > 0
    `)) as unknown as ChainRow[];
  const predecessorsOf = new Map<string, { id: string; createdAt: Date; emailMessageId: string }[]>();
  for (const r of chain) {
    const list = predecessorsOf.get(r.root_id) ?? [];
    // Una superata raggiunta per due strade conta una volta.
    if (!list.some((p) => p.id === r.id)) list.push({ id: r.id, createdAt: new Date(Number(r.created_ms)), emailMessageId: r.email_message_id });
    predecessorsOf.set(r.root_id, list);
  }

  // 2. Le righe `closures` delle proposte (applied e suggested, da una mail o da un rilascio).
  const autoDoneClosureIds = proposals.flatMap((p) => (p.autoDone ?? []).map((e) => e.closureId).filter((id): id is string => typeof id === "string"));
  const closureRows = await db
    .select({
      id: closures.id,
      targetId: closures.targetId,
      source: closures.source,
      sourceRef: closures.sourceRef,
      sourceCode: closures.sourceCode,
      state: closures.state,
      actionIndices: closures.actionIndices,
      decidedAt: closures.decidedAt,
      createdAt: closures.createdAt,
      crossThread: closures.crossThread,
    })
    .from(closures)
    .where(
      or(
        and(eq(closures.targetKind, "email_proposal"), inArray(closures.targetId, ids), inArray(closures.state, ["applied", "suggested"]), inArray(closures.source, ["email", "release"])),
        autoDoneClosureIds.length > 0 ? and(inArray(closures.id, autoDoneClosureIds), inArray(closures.state, ["applied", "suggested"])) : undefined,
      ),
    );
  const closureById = new Map(closureRows.map((c) => [c.id, c]));

  // 3. I messaggi, con la COPIA di chi guarda (stessa chiave, una sua casella).
  const messageIds = new Set<string>();
  for (const p of proposals) {
    messageIds.add(p.emailMessageId);
    for (const e of p.autoDone ?? []) if (typeof e.byEmailMessageId === "string") messageIds.add(e.byEmailMessageId);
  }
  for (const list of predecessorsOf.values()) for (const p of list) messageIds.add(p.emailMessageId);
  for (const c of closureRows) if (c.source === "email" && c.sourceRef) messageIds.add(c.sourceRef);
  const mailRows: MailRow[] =
    messageIds.size === 0
      ? []
      : await db
          .select({
            id: emailMessages.id,
            accountId: emailMessages.accountId,
            threadId: emailMessages.threadId,
            key: sql<string>`coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId})`,
            fromName: emailMessages.fromName,
            fromAddress: emailMessages.fromAddress,
            subject: emailMessages.subject,
            receivedAt: emailMessages.receivedAt,
            toAddresses: emailMessages.toAddresses,
            ccAddresses: emailMessages.ccAddresses,
            mailbox: googleAccounts.email,
          })
          .from(emailMessages)
          .leftJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
          .where(inArray(emailMessages.id, [...messageIds]));
  const mailById = new Map(mailRows.map((m) => [m.id, m]));
  const keys = [...new Set(mailRows.map((m) => m.key))];
  const ownCopies =
    keys.length === 0
      ? []
      : await db
          .select({
            key: sql<string>`coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId})`,
            id: emailMessages.id,
            accountId: emailMessages.accountId,
            threadId: emailMessages.threadId,
          })
          .from(emailMessages)
          .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
          .where(
            and(
              eq(googleAccounts.userId, viewerId),
              sql`coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId}) in (${sql.join(
                keys.map((k) => sql`${k}`),
                sql`, `,
              )})`,
            ),
          );
  const ownByKey = new Map<string, { id: string; accountId: string; threadId: string }>();
  for (const c of ownCopies) if (!ownByKey.has(c.key)) ownByKey.set(c.key, c);

  // 4. I rilasci.
  const releaseIds = [...new Set(closureRows.filter((c) => c.source === "release" && c.sourceRef).map((c) => c.sourceRef!))];
  const releaseRows = releaseIds.length === 0 ? [] : await db.select({ id: releases.id, code: releases.code, mergedAt: releases.mergedAt }).from(releases).where(inArray(releases.id, releaseIds));
  const releaseById = new Map(releaseRows.map((r) => [r.id, r]));

  // Fra thread: chi guarda è sulla mail? Due query per mail, una volta per mail.
  const onMailCache = new Map<string, boolean>();
  const onMail = async (m: MailRow): Promise<boolean> => {
    const cached = onMailCache.get(m.id);
    if (cached !== undefined) return cached;
    const value = (await resolveRecipientUserIds(db, [m.fromAddress, ...(m.toAddresses ?? []), ...(m.ccAddresses ?? []), m.mailbox])).includes(viewerId);
    onMailCache.set(m.id, value);
    return value;
  };
  const mailSource = async (
    p: SourceProposal,
    role: MailProposalSource["role"],
    messageId: string,
    crossThread: boolean,
    actionIndices: number[],
  ): Promise<MailProposalSource | null> => {
    const m = mailById.get(messageId);
    // Una mail potata non è più una fonte da mostrare.
    if (!m) return null;
    // Nello stesso thread un DESTINATARIO la vede (Scelta 7); fra thread, o per un
    // non destinatario, solo chi è fra gli indirizzi di quella mail.
    const visible = (p.viewerIsRecipient && !crossThread) || (await onMail(m));
    const own = visible ? ownByKey.get(m.key) : undefined;
    return {
      kind: "email",
      role,
      at: m.receivedAt.toISOString(),
      from: visible ? (m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress) : null,
      subject: visible ? m.subject : null,
      thread: own ? { accountId: own.accountId, threadId: own.threadId } : null,
      messageId: own?.id ?? null,
      releaseId: null,
      releaseCode: null,
      actionIndices,
    };
  };

  for (const p of proposals) {
    const sources: MailProposalSource[] = [];
    const updates: number[] = [];
    const predecessors = predecessorsOf.get(p.id) ?? [];
    const createdAt = predecessors.reduce((min, q) => (q.createdAt < min ? q.createdAt : min), p.createdAt);
    if (predecessors.length > 0) updates.push(p.createdAt.getTime());

    const origin = await mailSource(p, "origin", p.emailMessageId, false, []);
    if (origin) sources.push(origin);
    const seenPredecessorMails = new Set<string>([p.emailMessageId]);
    for (const q of predecessors) {
      if (seenPredecessorMails.has(q.emailMessageId)) continue;
      seenPredecessorMails.add(q.emailMessageId);
      const s = await mailSource(p, "superseded", q.emailMessageId, false, []);
      if (s) sources.push(s);
    }

    // Le azioni chiuse da sole, raggruppate per mail.
    const byMail = new Map<string, { indices: number[]; crossThread: boolean }>();
    for (const e of p.autoDone ?? []) {
      if (typeof e.byEmailMessageId !== "string") continue;
      const t = Date.parse(e.at);
      if (!Number.isNaN(t)) updates.push(t);
      const group = byMail.get(e.byEmailMessageId) ?? { indices: [], crossThread: false };
      group.indices.push(e.index);
      if (e.closureId && closureById.get(e.closureId)?.crossThread) group.crossThread = true;
      byMail.set(e.byEmailMessageId, group);
    }
    for (const [messageId, group] of byMail) {
      const s = await mailSource(p, "auto_done", messageId, group.crossThread, [...group.indices].sort((a, b) => a - b));
      if (s) sources.push(s);
    }

    const ownAutoDoneClosures = new Set((p.autoDone ?? []).map((e) => e.closureId).filter((id): id is string => typeof id === "string"));
    for (const c of closureRows) {
      if (c.targetId !== p.id || (c.state !== "applied" && c.state !== "suggested")) continue;
      if (c.state === "applied" && c.decidedAt) updates.push(c.decidedAt.getTime());
      // Una chiusura per azione già in `auto_done` c'è già (sopra): conta solo come
      // aggiornamento. La chiusura FINALE dopo una parziale porta `action_indices`
      // ma non entra in `auto_done` (`applyClosure`): quella è una fonte a sé.
      if (c.state === "applied" && c.actionIndices != null && ownAutoDoneClosures.has(c.id)) continue;
      // «Sembra fatta» solo su una proposta ancora da decidere (come `seemsDoneByOf`).
      if (c.state === "suggested" && !p.open) continue;
      const role: MailProposalSource["role"] = c.state === "applied" ? "closure" : "seems_done";
      const indices = [...(c.actionIndices ?? [])].sort((a, b) => a - b);
      if (c.source === "email" && c.sourceRef) {
        const s = await mailSource(p, role, c.sourceRef, c.crossThread, indices);
        if (s) sources.push(s);
      } else if (c.source === "release" && c.sourceRef) {
        const r = releaseById.get(c.sourceRef);
        if (!r) continue;
        sources.push({
          kind: "release",
          role,
          at: r.mergedAt.toISOString(),
          from: null,
          subject: null,
          thread: null,
          messageId: null,
          releaseId: r.id,
          releaseCode: c.sourceCode ?? r.code,
          actionIndices: indices,
        });
      }
    }

    // In ordine cronologico; a pari data, la mail d'origine prima.
    sources.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || Number(b.role === "origin") - Number(a.role === "origin"));
    out.set(p.id, {
      chainCreatedAt: predecessors.length > 0 ? createdAt.toISOString() : null,
      updatedAt: updates.length > 0 ? new Date(Math.max(...updates)).toISOString() : null,
      sources,
    });
  }
  return out;
}
