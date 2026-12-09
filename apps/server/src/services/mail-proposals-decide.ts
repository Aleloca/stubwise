import { appUrl } from "@stubwise/shared";
import {
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  notifications,
  projectMembers,
  projects,
  roles,
  settleProposalSuggestion,
  users,
  type Db,
} from "@stubwise/db";
import { t, type Language } from "@stubwise/i18n";
import {
  canSeeMeeting,
  ignoreProposalOption,
  mailActionAssignee,
  MailActionFailed,
  permissionForMailAction,
  permissionForMailAlreadyDone,
  projectPermissionsOfUser,
  projectViewerIds,
  publishNotification,
  runMailProposalActions,
  sharedProposalOptions,
  validTicketPatch,
  type GoogleProposalHandedEvent,
} from "@stubwise/notifications";
import type { MailProposal, ProjectPermission } from "@stubwise/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SessionUser } from "../auth/session.js";
import { getContentLanguage } from "../settings.js";
import { decideLegacy } from "./mail-proposals-legacy.js";
import { memberObject, putProjectMember, RoleRuleError } from "./roles.js";
import { recordChange } from "./change-log.js";
import { assigneeIdsOf, proposalPermissionsOf } from "./mail-proposals.js";
import { recordAlreadyDoneDecision, type AlreadyDoneResult } from "./already-done.js";

// La patch ristretta della task sta con l'esecutore condiviso (3 dic 2026); la
// si ri-esporta, così nessun import cambia.
export { validTicketPatch };

/**
 * DECIDERE UNA PROPOSTA CONDIVISA DELLA POSTA (area 6, fetta 2, D4).
 *
 * Chi decide: un destinatario registrato (`email_proposal_recipients`), coi
 * SUOI permessi nel progetto per OGNI azione scelta. Il primo che decide la
 * chiude per tutti: la riga si blocca (`FOR UPDATE`) e lo stato si
 * ricontrolla dentro la transazione, quindi due conferme simultanee ne
 * eseguono UNA (l'altra ha `already_handled` con chi ha deciso), e le card di
 * tutti i destinatari si chiudono insieme.
 *
 * La conferma PARZIALE (`indices`) esegue solo le azioni scelte, tutte o
 * nessuna: un'azione che fallisce annulla le altre (una transazione), e la
 * proposta resta `failed` con l'errore. `edits` cambia i campi modificabili
 * di un'azione scelta, e solo quelli (il progetto e il bersaglio no: si
 * cambiano con «Sposta»).
 *
 * Gli esecutori sono gli stessi della posta di prima (intake delle richieste,
 * milestone, patch e commento delle task, registro decisioni da TEMPLATE, mai
 * prosa del modello), più la task (`createTicket`, con `source = email`:
 * contenuto venuto da fuori per la regola «almeno B»). Dal 3 dic 2026 il ciclo
 * delle azioni sta in `@stubwise/notifications` (`runMailProposalActions`),
 * perché lo usa anche la chiusura automatica del worker: una sola
 * implementazione per azione.
 *
 * «Già fatta» (1 dic 2026, {@link alreadyDoneMailProposal}) è la STESSA
 * conferma — stesse regole, stessi indici, stesse modifiche, stessi permessi —
 * ma ciò che nasce nasce già chiuso (`already-done.ts`), la proposta si chiude
 * con l'esito `{ type: "already_done" }` e il registro decisioni prende una
 * riga da template.
 */

export type DecideError =
  | "not_found"
  | "already_handled"
  | "forbidden"
  | "invalid_selection"
  | "invalid_edits"
  | "invalid_assignee"
  | "invalid_target"
  /** «Quale progetto?»: la mail ha già una proposta (viva o decisa) su quel progetto. */
  | "already_in_project";

export type DecideResult =
  | { ok: true; status: "confirmed"; results: MailProposal["results"]; alreadyDone?: boolean }
  | { ok: true; status: "failed"; error: string }
  | { ok: true; status: "ignored" }
  | { ok: true; status: "handed" }
  | { ok: true; status: "moved"; projectId: string }
  | { ok: false; error: DecideError; decidedBy?: { userId: string; name: string } | null };

/** Chi decide: basta l'id, i permessi si leggono dal DB (anche dall'inbox). */
type Viewer = { id: string };
interface StoredAction {
  type: string;
  args: Record<string, unknown>;
}

/** I campi che una persona può modificare, per tipo (il prototipo). */
const EDITABLE: Record<string, readonly string[]> = {
  create_task: ["title", "description", "assigneeId", "dueDate"],
  create_backlog_item: ["title", "description"],
  comment_ticket: ["body"],
  create_milestone: ["name", "dueDate"],
  update_ticket: ["patch"],
  record_decision: [],
};

const OPEN = new Set(["classified", "proposed"]);

/** La proposta che chi guarda può decidere, o l'errore. */
async function loadDecidable(db: Db, viewer: Viewer, id: string) {
  const [row] = await db
    .select({
      proposal: emailProposals,
      message: emailMessages,
      mailboxEmail: googleAccounts.email,
      recipient: emailProposalRecipients.userId,
    })
    .from(emailProposals)
    .leftJoin(emailProposalRecipients, and(eq(emailProposalRecipients.proposalId, emailProposals.id), eq(emailProposalRecipients.userId, viewer.id)))
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(and(eq(emailProposals.id, id), inArray(emailProposals.audience, ["mail_recipients", "meeting_invitees"])));
  if (!row) return null;
  const permissions = await proposalPermissionsOf(db, viewer.id, row.proposal);
  if (!permissions) return null;
  // F5a (Q1, e review F5a punto 9): una proposta di riunione la decide chi
  // vede la riunione ADESSO, DERIVATO a lettura — anche chi è stato invitato
  // dopo la pubblicazione e non ha una riga fra i destinatari, anche senza
  // aver ricevuto l'email —; la prima decisione chiude per tutti. Un
  // invitato tolto da Google non è più fra loro (salvo una passata a lui).
  const isRecipient =
    row.proposal.audience === "meeting_invitees"
      ? Boolean(row.proposal.meetingNoteId && (await canSeeMeeting(db, row.proposal.meetingNoteId, viewer.id)))
      : row.recipient !== null;
  // Non destinatario: solo una proposta PASSATA, e solo a chi ha il permesso
  // di OGNI sua azione nel progetto (il prototipo).
  if (!isRecipient && !(row.proposal.handedAt && coversAll(row.proposal, permissions))) return null;
  return { proposal: row.proposal, message: row.message, mailboxEmail: row.mailboxEmail, permissions, isRecipient };
}

/** Chi ha il permesso di ogni azione della proposta. */
export function coversAll(proposal: { classification: unknown }, permissions: ReadonlySet<ProjectPermission>): boolean {
  const actions = (proposal.classification as { actions?: StoredAction[] }).actions ?? [];
  return actions.length > 0 && actions.every((a) => {
    const needed = permissionForMailAction(a.type);
    return !needed || permissions.has(needed as ProjectPermission);
  });
}

async function decidedByOf(db: Db, userId: string | null) {
  if (!userId) return null;
  const [row] = await db.select({ userId: users.id, displayName: users.displayName, email: users.email }).from(users).where(eq(users.id, userId));
  return row ? { userId: row.userId, name: row.displayName ?? row.email.split("@")[0]! } : null;
}

/** Chiude le card di TUTTI i destinatari. */
async function closeCards(tx: Parameters<Parameters<Db["transaction"]>[0]>[0], proposalId: string): Promise<void> {
  const rows = await tx
    .select({ id: emailProposalRecipients.notificationId })
    .from(emailProposalRecipients)
    .where(eq(emailProposalRecipients.proposalId, proposalId));
  const ids = rows.map((r) => r.id).filter((id): id is string => id !== null);
  if (ids.length > 0) {
    await tx
      .update(notifications)
      .set({ status: "handled", handledAt: new Date() })
      .where(and(inArray(notifications.id, ids), eq(notifications.status, "open")));
  }
  // Lotto 4 (§2): anche le card dei decisori di una passata.
  await tx
    .update(notifications)
    .set({ status: "handled", handledAt: new Date() })
    .where(and(eq(notifications.kind, "google.proposal_handed"), sql`${notifications.event}->>'proposalId' = ${proposalId}`, eq(notifications.status, "open")));
}

function validDate(value: unknown): boolean {
  return value === null || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
}

/** Applica le modifiche consentite; `null` = modifiche non valide. */
function applyEdits(action: StoredAction, edit: Record<string, unknown>): StoredAction | null {
  const allowed = EDITABLE[action.type] ?? [];
  const args = { ...action.args };
  for (const [key, value] of Object.entries(edit)) {
    if (!allowed.includes(key)) return null;
    if ((key === "title" || key === "name" || key === "body") && (typeof value !== "string" || value.trim() === "")) return null;
    if (key === "description" && typeof value !== "string") return null;
    if (key === "dueDate" && !validDate(value)) return null;
    if (key === "assigneeId" && value !== null && typeof value !== "string") return null;
    if (key === "patch" && !validTicketPatch(value)) return null;
    args[key] = typeof value === "string" ? value.trim() : value;
  }
  return { type: action.type, args };
}

type ConfirmInput = { indices?: number[] | undefined; edits?: Record<string, Record<string, unknown>> | undefined };

/** SOLO per i test: gira fra le letture e il lock della transazione (la corsa con il worker, 0263). */
type ExecuteHooks = { beforeLock?: () => Promise<void> };

export function confirmMailProposal(db: Db, viewer: Viewer, id: string, input: ConfirmInput, lang: Language, hooks: ExecuteHooks = {}): Promise<DecideResult> {
  return executeMailProposal(db, viewer, id, input, lang, false, hooks);
}

/**
 * «Già fatta»: la conferma (stesso corpo, stesse regole) con i risultati nati
 * già chiusi. Un id che non è una proposta condivisa della posta va al
 * calendario, come la conferma (`decideLegacy` → `decideCalendar`).
 */
export function alreadyDoneMailProposal(db: Db, viewer: Viewer, id: string, input: ConfirmInput, lang: Language, hooks: ExecuteHooks = {}): Promise<DecideResult> {
  return executeMailProposal(db, viewer, id, input, lang, true, hooks);
}

async function executeMailProposal(
  db: Db,
  viewer: Viewer,
  id: string,
  input: ConfirmInput,
  lang: Language,
  alreadyDone: boolean,
  hooks: ExecuteHooks = {},
): Promise<DecideResult> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded) {
    return (
      (await decideLegacy(db, viewer.id, id, { kind: "confirm", indices: input.indices, edits: input.edits, ...(alreadyDone ? { alreadyDone: true as const } : {}) })) ?? {
        ok: false,
        error: "not_found",
      }
    );
  }
  const { proposal, message, mailboxEmail, permissions } = loaded;
  if (!OPEN.has(proposal.status)) {
    return { ok: false, error: "already_handled", decidedBy: await decidedByOf(db, proposal.decidedByUserId) };
  }
  const stored = proposal.classification as { actions?: StoredAction[]; choose?: unknown };
  if (stored.choose) return { ok: false, error: "invalid_selection" };
  const all = stored.actions ?? [];

  // Chiusura per azione (0263, Task 11): le azioni chiuse DA SOLE non si
  // rifanno. Senza `indices` si agisce sul RESTO; un indice chiuso è un errore.
  const closed = new Set((proposal.autoDone ?? []).map((r) => r.index));
  const indices = input.indices ?? all.map((_, i) => i).filter((i) => !closed.has(i));
  if (
    indices.length === 0 ||
    new Set(indices).size !== indices.length ||
    indices.some((i) => !Number.isInteger(i) || i < 0 || i >= all.length || closed.has(i))
  ) {
    return { ok: false, error: "invalid_selection" };
  }
  const chosen: StoredAction[] = [];
  for (const index of indices) {
    const edit = input.edits?.[String(index)];
    const action = edit ? applyEdits(all[index]!, edit) : all[index]!;
    if (!action) return { ok: false, error: "invalid_edits" };
    chosen.push(action);
  }
  if (input.edits && Object.keys(input.edits).some((k) => !indices.includes(Number(k)))) return { ok: false, error: "invalid_edits" };

  // «Già fatta» chiede `backlog.edit` per la richiesta (nasce archiviata): M3.
  const permissionFor = alreadyDone ? permissionForMailAlreadyDone : permissionForMailAction;
  for (const action of chosen) {
    const needed = permissionFor(action.type);
    if (needed && !permissions.has(needed as ProjectPermission)) return { ok: false, error: "forbidden" };
  }
  // Un incaricato fuori dal progetto: lo si aggiunge come Contributor
  // (`confirm-with-members`), o si sceglie un altro.
  const assignees = chosen.map(mailActionAssignee).filter((a): a is string => a !== null);
  if (assignees.length > 0) {
    const viewers = new Set(await projectViewerIds(db, proposal.projectId));
    if (assignees.some((a) => !viewers.has(a))) return { ok: false, error: "invalid_assignee" };
  }

  const [project] = await db.select({ code: projects.code }).from(projects).where(eq(projects.id, proposal.projectId));
  const from = message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress;
  const subject = message.subject ?? t(lang, "email.input.none");
  const isMeeting = proposal.audience === "meeting_invitees";

  await hooks.beforeLock?.();
  try {
    return await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ status: emailProposals.status, decidedBy: emailProposals.decidedByUserId, autoDone: emailProposals.autoDone, results: emailProposals.results })
        .from(emailProposals)
        .where(eq(emailProposals.id, id))
        .for("update");
      if (!locked || !OPEN.has(locked.status)) {
        return { ok: false as const, error: "already_handled" as const, decidedBy: await decidedByOf(db, locked?.decidedBy ?? null) };
      }
      // Sotto il lock: il worker può aver chiuso un'azione fra la lettura e qui. Chi ha
      // SCELTO un'azione ora chiusa riceve `invalid_selection`; chi non ha scelto niente
      // («il resto») conferma il resto di adesso, se ne resta.
      const closedNow = new Set((locked.autoDone ?? []).map((r) => r.index));
      let finalIndices = indices;
      let finalChosen = chosen;
      if (input.indices === undefined) {
        const keep = indices.flatMap((index, k) => (closedNow.has(index) ? [] : [{ index, action: chosen[k]! }]));
        finalIndices = keep.map((x) => x.index);
        finalChosen = keep.map((x) => x.action);
        if (finalIndices.length === 0) return { ok: false as const, error: "invalid_selection" as const };
      } else if (indices.some((i) => closedNow.has(i))) {
        return { ok: false as const, error: "invalid_selection" as const };
      }
      const { results } = await runMailProposalActions(tx, {
        proposal,
        projectCode: project?.code ?? null,
        actions: finalChosen,
        indices: finalIndices,
        mode: alreadyDone ? "already_done" : "confirm",
        actorId: viewer.id,
        requesterId: viewer.id,
        lang,
        from,
        subject,
        mailboxEmail,
        threadId: message.threadId,
      });
      await tx
        .update(emailProposals)
        .set({
          status: "actioned",
          decidedByUserId: viewer.id,
          decidedAt: new Date(),
          // La conferma di una persona dopo una chiusura parziale: gli indici chiusi da soli più quelli
          // scelti (null = tutte, come prima). I risultati si accumulano a quelli delle azioni chiuse.
          confirmedIndices: confirmedIndicesOf([...closedNow, ...finalIndices], all.length),
          results: [...(closedNow.size > 0 ? (locked.results ?? []) : []), ...results],
          // «Già fatta»: l'esito distinto, letto a lettura (`isAlreadyDoneOutcome`).
          ...(alreadyDone ? { outcome: { type: "already_done" } } : {}),
        })
        .where(eq(emailProposals.id, id));
      if (alreadyDone) {
        await recordAlreadyDoneDecision(tx, {
          projectId: proposal.projectId,
          lang,
          decidedByUserId: viewer.id,
          // Un traguardo che c'era già (id vuoto) non è stato «completato».
          results: results.map((r): AlreadyDoneResult => (r.kind === "milestone" && r.id === "" ? { kind: "milestone_exists" } : r)),
          sourceRef: { proposalId: proposal.id },
          origin: isMeeting ? { kind: "meeting", proposalId: proposal.id } : { kind: "email", proposalId: proposal.id, from, subject },
        });
      }
      await closeCards(tx, id);
      // «Sembra fatta» da un rilascio (parte C): la decisione la chiude.
      await settleProposalSuggestion(tx, { proposalId: id, state: "applied", actorId: viewer.id });
      return { ok: true as const, status: "confirmed" as const, results, ...(alreadyDone ? { alreadyDone: true } : {}) };
    });
  } catch (err) {
    if (!(err instanceof MailActionFailed)) throw err;
    // Tutto annullato; la proposta resta fallita, per tutti, con l'errore —
    // ma SOLO se è ancora aperta: fra il rollback e qui un altro destinatario
    // può averla decisa, e il suo esito non si sovrascrive (review F2, punto 3).
    const failed = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(emailProposals)
        .set({ status: "failed", error: err.message, decidedByUserId: viewer.id, decidedAt: new Date() })
        .where(and(eq(emailProposals.id, id), inArray(emailProposals.status, ["classified", "proposed"])))
        .returning({ id: emailProposals.id });
      if (updated) {
        await closeCards(tx, id);
        // Fallita: nessuno ha deciso «non è fatta», la riga si CANCELLA (dopo un
        // «Riproponi» un rilascio successivo la può riproporre).
        await settleProposalSuggestion(tx, { proposalId: id, state: "removed", actorId: viewer.id });
      }
      return Boolean(updated);
    });
    if (!failed) {
      const [now] = await db.select({ decidedByUserId: emailProposals.decidedByUserId }).from(emailProposals).where(eq(emailProposals.id, id));
      return { ok: false, error: "already_handled", decidedBy: await decidedByOf(db, now?.decidedByUserId ?? null) };
    }
    return { ok: true, status: "failed", error: err.message };
  }
}

/** Gli indici confermati, ordinati; null se coprono tutte le azioni (la forma di prima). */
function confirmedIndicesOf(indices: readonly number[], total: number): number[] | null {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  return sorted.length < total ? sorted : null;
}

/**
 * «Ignora»: chiude la proposta per tutti. Chi la vede può ignorarla. Dopo una
 * chiusura parziale le voci nate dalle azioni chiuse restano dove sono (0263).
 */
export async function ignoreMailProposal(db: Db, viewer: Viewer, id: string): Promise<DecideResult> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded) return (await decideLegacy(db, viewer.id, id, { kind: "ignore" })) ?? { ok: false, error: "not_found" };
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(emailProposals)
      .set({ status: "ignored", decidedByUserId: viewer.id, decidedAt: new Date(), outcome: { type: "ignored" } })
      .where(and(eq(emailProposals.id, id), inArray(emailProposals.status, ["classified", "proposed"])))
      .returning({ id: emailProposals.id });
    if (!updated) {
      return { ok: false as const, error: "already_handled" as const, decidedBy: await decidedByOf(db, loaded.proposal.decidedByUserId) };
    }
    await closeCards(tx, id);
    await settleProposalSuggestion(tx, { proposalId: id, state: "dismissed", actorId: viewer.id });
    return { ok: true as const, status: "ignored" as const };
  });
}

/** Una notifica è la card di una proposta CONDIVISA? (Per l'inbox.) */
export async function sharedProposalOfNotification(db: Db, userId: string, notificationId: string): Promise<string | null> {
  const [row] = await db
    .select({ proposalId: emailProposalRecipients.proposalId })
    .from(emailProposalRecipients)
    .where(and(eq(emailProposalRecipients.notificationId, notificationId), eq(emailProposalRecipients.userId, userId)));
  if (row) return row.proposalId;
  return (await handedSharedProposalsOf(db, userId, [notificationId])).get(notificationId) ?? null;
}

/**
 * Rimandi, lotto 4 (§2, D-2.A = a): la card di chi decide una proposta
 * CONDIVISA passata. Il legame è `event->>'proposalId'` (l'id della riga, vero
 * alla pubblicazione) più l'audience della RIGA: una passata di PRIMA
 * (`mailbox_owner`) resta all'esecutore di prima. Notifica → proposta.
 */
export async function handedSharedProposalsOf(db: Db, userId: string, notificationIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (notificationIds.length === 0) return out;
  const rows = await db
    .select({ notificationId: notifications.id, proposalId: emailProposals.id })
    .from(notifications)
    .innerJoin(emailProposals, sql`${emailProposals.id}::text = ${notifications.event}->>'proposalId'`)
    .where(
      and(
        inArray(notifications.id, [...notificationIds]),
        eq(notifications.userId, userId),
        eq(notifications.kind, "google.proposal_handed"),
        inArray(emailProposals.audience, ["mail_recipients", "meeting_invitees"]),
      ),
    );
  for (const r of rows) out.set(r.notificationId, r.proposalId);
  return out;
}

/** I tipi che si possono spostare su un altro progetto (il prototipo). */
const PORTABLE = new Set(["create_task", "create_backlog_item", "record_decision", "create_milestone"]);

/**
 * «Passa al progetto»: chi NON può confermarla la passa a chi nel progetto ha
 * il permesso di ogni sua azione, che da lì la vede (con l'estratto, non il
 * messaggio) e la decide. Resta aperta, e la trova in «Da decidere»
 * (`/proposals?status=handed`).
 *
 * Rimandi, lotto 4 (§2, D-2.0 del maintainer): nella STESSA transazione del
 * passaggio, una card `google.proposal_handed` a ognuno di quei decisori
 * (membri del progetto, full admin compresi, col permesso di OGNI azione), né
 * a chi passa né a chi è già destinatario (ha la sua card). La card non nomina
 * l'origine né chi passa (`shared: true`); le sue opzioni sono le azioni
 * nell'ordine più «Non fare nulla», come la card dei destinatari, così `/act`
 * usa gli stessi indici. Nessun decisore: nessuna card, il passaggio riesce.
 */
export async function handMailProposal(db: Db, viewer: Viewer, id: string, opts: { publicUrl?: string } = {}): Promise<DecideResult> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded) return (await decideLegacy(db, viewer.id, id, { kind: "hand" })) ?? { ok: false, error: "not_found" };
  if (!loaded.isRecipient) return { ok: false, error: "not_found" };
  const { proposal, permissions } = loaded;
  if (!OPEN.has(proposal.status) || proposal.handedAt) {
    return { ok: false, error: "already_handled", decidedBy: await decidedByOf(db, proposal.decidedByUserId ?? proposal.handedByUserId) };
  }
  const stored = proposal.classification as { choose?: unknown; actions?: StoredAction[] };
  if (stored.choose || coversAll(proposal, permissions)) return { ok: false, error: "invalid_selection" };
  const lang = await getContentLanguage(db);
  const handed = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(emailProposals)
      .set({ handedAt: new Date(), handedByUserId: viewer.id })
      .where(and(eq(emailProposals.id, id), inArray(emailProposals.status, ["classified", "proposed"]), isNull(emailProposals.handedAt)))
      .returning({ id: emailProposals.id });
    if (!updated) return false;
    await publishHandedCards(tx, proposal, viewer.id, lang, opts.publicUrl ?? "");
    return true;
  });
  if (!handed) return { ok: false, error: "already_handled", decidedBy: null };
  return { ok: true, status: "handed" };
}

/** Le card dei decisori di una proposta condivisa appena passata (lotto 4, §2). */
async function publishHandedCards(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  proposal: typeof emailProposals.$inferSelect,
  handedBy: string,
  lang: Language,
  publicUrl: string,
): Promise<void> {
  const actions = (proposal.classification as { actions?: StoredAction[] }).actions ?? [];
  const [project] = await tx.select({ id: projects.id, name: projects.name, code: projects.code }).from(projects).where(eq(projects.id, proposal.projectId));
  if (!project) return;
  const options = sharedProposalOptions(lang, project.id, actions.map((a) => ({ type: a.type, args: (a.args ?? {}) as Record<string, unknown> })));
  if (options.length === 0) return;
  const recipients = new Set(
    (await tx.select({ userId: emailProposalRecipients.userId }).from(emailProposalRecipients).where(eq(emailProposalRecipients.proposalId, proposal.id))).map((r) => r.userId),
  );
  const deciders: string[] = [];
  for (const userId of await projectViewerIds(tx, project.id)) {
    if (userId === handedBy || recipients.has(userId)) continue;
    // Un invitato della riunione la vede già, e la decide dalla sua card.
    if (proposal.audience === "meeting_invitees" && proposal.meetingNoteId && (await canSeeMeeting(tx, proposal.meetingNoteId, userId))) continue;
    if (coversAll(proposal, (await projectPermissionsOfUser(tx, userId, project.id)) ?? new Set())) deciders.push(userId);
  }
  if (deciders.length === 0) return;
  const ignore = ignoreProposalOption(lang);
  const event: GoogleProposalHandedEvent = {
    kind: "google.proposal_handed",
    proposalId: proposal.id,
    source: "email",
    projectId: project.id,
    projectName: project.name,
    projectUrl: appUrl(publicUrl, { to: "project", projectCode: project.code }),
    handedBy: "",
    signal: "request",
    from: "",
    subject: "",
    question: t(lang, "google.proposal.question.handedShared", { project: project.name }),
    options: [...options.map((o) => ({ label: o.label })), { label: ignore.label, consequence: ignore.consequence }],
    actions: [...options.map((o) => o.action), ignore.action],
    // VUOTO apposta (rollback): l'esecutore di PRIMA (`answerGoogleProposal`,
    // per le passate `mailbox_owner`) esige un indice per opzione, quindi su
    // un server più vecchio questa card risponde `proposal_stale` e non esegue
    // niente. Il server di adesso la instrada sul servizio delle condivise.
    sourceOptionIndices: [],
    recommendedIndex: 0,
    allowFreeText: false,
    shared: true,
  };
  await publishNotification(tx, event, { projectId: project.id, onlyUserIds: deciders });
}

/**
 * «Sposta su un altro progetto»: una proposta nuova sul progetto scelto, con
 * le stesse azioni (le pubblica il worker al giro dopo, ai destinatari membri
 * di QUEL progetto); questa si chiude per tutti. Chi sposta è un destinatario
 * che vede il progetto di arrivo; le azioni sono tutte spostabili; sul
 * progetto di arrivo non c'è già una proposta per questa email.
 */
export async function reassignMailProposal(db: Db, viewer: Viewer, id: string, targetProjectId: string, hooks: ExecuteHooks = {}): Promise<DecideResult> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded) return (await decideLegacy(db, viewer.id, id, { kind: "reassign", projectId: targetProjectId })) ?? { ok: false, error: "not_found" };
  if (!loaded.isRecipient) return { ok: false, error: "not_found" };
  const { proposal } = loaded;
  if (!OPEN.has(proposal.status)) return { ok: false, error: "already_handled", decidedBy: await decidedByOf(db, proposal.decidedByUserId) };
  const stored = proposal.classification as { actions?: StoredAction[]; choose?: unknown; summary?: string };
  const actions = stored.actions ?? [];
  if (stored.choose || actions.length === 0 || !actions.every((a) => PORTABLE.has(a.type))) return { ok: false, error: "invalid_selection" };
  // Eseguita in parte (0263): spostarla separerebbe le voci nate dalla loro proposta.
  if ((proposal.autoDone ?? []).length > 0) return { ok: false, error: "invalid_selection" };
  if (targetProjectId === proposal.projectId || !(await projectPermissionsOfUser(db, viewer.id, targetProjectId))) {
    return { ok: false, error: "invalid_target" };
  }
  await hooks.beforeLock?.();
  return db.transaction(async (tx) => {
    const [locked] = await tx.select({ status: emailProposals.status, autoDone: emailProposals.autoDone }).from(emailProposals).where(eq(emailProposals.id, id)).for("update");
    if (!locked || !OPEN.has(locked.status)) return { ok: false as const, error: "already_handled" as const, decidedBy: null };
    // Sotto il lock: il worker può aver chiuso un'azione dopo il controllo qui sopra (0263).
    if ((locked.autoDone ?? []).length > 0) return { ok: false as const, error: "invalid_selection" as const };
    const [created] = await tx
      .insert(emailProposals)
      .values({
        emailMessageId: proposal.emailMessageId,
        projectId: targetProjectId,
        rfcMessageId: proposal.rfcMessageId,
        // F5a: una proposta di riunione spostata resta della sua riunione.
        audience: proposal.audience,
        meetingNoteId: proposal.meetingNoteId,
        status: "classified",
        classification: { version: 2, summary: stored.summary ?? "", actions, movedFrom: proposal.projectId, movedBy: viewer.id },
      })
      .onConflictDoNothing()
      .returning({ id: emailProposals.id });
    if (!created) return { ok: false as const, error: "invalid_target" as const };
    await tx
      .update(emailProposals)
      .set({ status: "ignored", decidedByUserId: viewer.id, decidedAt: new Date(), outcome: { type: "reassigned_to", projectId: targetProjectId } })
      .where(eq(emailProposals.id, id));
    await closeCards(tx, id);
    // L'indicazione NON passa alla proposta nuova: era di un rilascio di QUESTO progetto.
    await settleProposalSuggestion(tx, { proposalId: id, state: "dismissed", actorId: viewer.id });
    return { ok: true as const, status: "moved" as const, projectId: targetProjectId };
  });
}

/**
 * «Quale progetto?»: la persona sceglie fra i progetti incerti, o uno
 * qualunque che vede e non è archiviato. La domanda se
 * ne va (le card si chiudono) e l'email si riclassifica per QUEL progetto
 * soltanto (`email_messages.project_id`, letto da `classify-v2.ts`), in ogni
 * casella che la contiene; le proposte nuove le pubblica il worker.
 */
export async function chooseMailProposalProject(db: Db, viewer: Viewer, id: string, projectId: string): Promise<DecideResult> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded || !loaded.isRecipient) return { ok: false, error: "not_found" };
  const { proposal } = loaded;
  if (!OPEN.has(proposal.status)) return { ok: false, error: "already_handled", decidedBy: await decidedByOf(db, proposal.decidedByUserId) };
  const choose = (proposal.classification as { choose?: { projectIds?: string[] } }).choose?.projectIds;
  if (!choose) return { ok: false, error: "invalid_selection" };
  // Qualunque progetto che chi sceglie VEDE, non solo i candidati della domanda
  // (4 dic 2026, decisione del maintainer): i candidati li sceglie il worker
  // dai destinatari, e il progetto giusto può esserne fuori. `null` = non lo
  // vede, o è archiviato.
  if (!(await projectPermissionsOfUser(db, viewer.id, projectId))) return { ok: false, error: "invalid_target" };
  // Un full admin ha i permessi su qualunque id, anche uno che non esiste:
  // l'esistenza (e l'archivio) si verifica qui, o l'UPDATE violerebbe la FK
  // di `email_messages.project_id` (review della #190).
  const [exists] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), isNull(projects.archivedAt)));
  if (!exists) return { ok: false, error: "invalid_target" };
  // Il key della domanda: la stessa chiave delle copie della mail.
  const sameMail = sql`coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId}) = ${proposal.rfcMessageId}`;
  return db.transaction(async (tx) => {
    const [locked] = await tx.select({ status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, id)).for("update");
    if (!locked || !OPEN.has(locked.status)) return { ok: false as const, error: "already_handled" as const, decidedBy: null };
    // La mail ha già una proposta su quel progetto (viva o decisa, anche di
    // un'altra casella): la riclassificazione non potrebbe crearne un'altra
    // (gli indici unici email+progetto), quindi la scelta si rifiuta qui,
    // invece di cancellare la domanda per niente (4 dic 2026). Basta
    // `email_message_id` fra le copie della mail: ogni proposta ne ha uno, e
    // la sua chiave rfc è quella della copia; prende anche le righe di prima
    // con `rfc_message_id` NULL.
    const [taken] = await tx
      .select({ id: emailProposals.id })
      .from(emailProposals)
      .where(
        and(
          eq(emailProposals.projectId, projectId),
          sql`${emailProposals.id} <> ${id}`,
          sql`${emailProposals.emailMessageId} in (select ${emailMessages.id} from ${emailMessages} where ${sameMail})`,
        ),
      )
      .limit(1);
    if (taken) return { ok: false as const, error: "already_in_project" as const };
    await closeCards(tx, id);
    // PRIMA del DELETE: la riga di `closures` non ha una FK sulla proposta.
    await settleProposalSuggestion(tx, { proposalId: id, state: "dismissed", actorId: viewer.id });
    // La domanda non resta: la sua chiave (email, progetto) serve alla
    // proposta vera che nascerà per il progetto scelto.
    await tx.delete(emailProposals).where(eq(emailProposals.id, id));
    await tx
      .update(emailMessages)
      .set({ classificationState: null, status: "new", projectId, scopeProjectIds: [projectId], uncertainProjectIds: [] })
      .where(sameMail);
    return { ok: true as const, status: "moved" as const, projectId };
  });
}

/**
 * Conferma aggiungendo come Contributor gli incaricati che non sono membri
 * (`addOutsiders`). Rotta con la riconferma; serve `project.members.manage`, e
 * l'aggiunta passa dalle regole di Membri (`putProjectMember`: escalation,
 * bersaglio sopra). Le persone restano nel progetto SOLO se la conferma
 * riesce: altrimenti chi è stato appena aggiunto se ne va *(O)*.
 */
export async function confirmMailProposalWithMembers(
  db: Db,
  viewer: Pick<SessionUser, "id" | "email" | "instancePermissions">,
  id: string,
  input: { indices?: number[] | undefined; edits?: Record<string, Record<string, unknown>> | undefined; addOutsiders: string[] },
  lang: Language,
  /** La traccia di ogni aggiunta e rimozione (il log della rotta). */
  log: (line: string, fields: Record<string, unknown>) => void = () => {},
  /** SOLO per i test: gira fra l'aggiunta dei Contributor e la conferma. */
  afterMembersAdded?: () => Promise<void>,
): Promise<DecideResult | { ok: false; error: "rule"; rule: RoleRuleError }> {
  const loaded = await loadDecidable(db, viewer, id);
  if (!loaded) return { ok: false, error: "not_found" };
  const { proposal, permissions } = loaded;
  if (!permissions.has("project.members.manage")) return { ok: false, error: "forbidden" };
  // Solo gli incaricati della proposta: non un id qualunque (review F2, punto
  // 6). Chi fra loro vede già il progetto si salta più sotto, come prima.
  const assignees = new Set(assigneeIdsOf((proposal.classification as { actions?: { type: string; args?: Record<string, unknown> }[] }).actions ?? []));
  if (input.addOutsiders.some((userId) => !assignees.has(userId))) return { ok: false, error: "invalid_selection" };
  const contributor = await presetRoleIdOf(db, "contributor");
  // Chi vede già il progetto (membri E full admin impliciti) non si aggiunge.
  const already = new Set(await projectViewerIds(db, proposal.projectId));
  // Le righe CREATE da questa chiamata, con la loro creazione: la rimozione
  // tocca solo quelle, e solo se sono ancora le stesse (stesso ruolo, stessa
  // creazione). Chi era già membro non si aggiunge e non si toglie mai.
  const added: { userId: string; createdAt: Date }[] = [];
  const undo = async () => {
    for (const row of added) {
      // Area 9, F2: la rimozione e la sua voce insieme (chiude «Audit vera
      // dei membri di progetto» del registro dei rimandi).
      const removed = await db.transaction(async (tx) => {
        const gone = await tx
          .delete(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, proposal.projectId),
              eq(projectMembers.userId, row.userId),
              eq(projectMembers.roleId, contributor),
              // Al millisecondo: `Date` non porta i µs di Postgres.
              sql`date_trunc('milliseconds', ${projectMembers.createdAt}) = ${row.createdAt.toISOString()}::timestamptz`,
            ),
          )
          .returning({ userId: projectMembers.userId });
        if (gone.length > 0) {
          const [who] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, row.userId));
          const [roleRow] = await tx.select({ name: roles.name }).from(roles).where(eq(roles.id, contributor));
          await recordChange(tx, { type: "member.removed", actor: viewer, projectId: proposal.projectId, data: { object: memberObject(who!), before: roleRow?.name ?? null, params: { via: "mail_proposal" } } });
        }
        return gone;
      });
      log(
        removed.length > 0
          ? "posta: Contributor tolto, la conferma della proposta non è riuscita"
          : "posta: Contributor NON tolto, la riga è cambiata nel frattempo",
        { proposalId: id, projectId: proposal.projectId, userId: row.userId, byUserId: viewer.id },
      );
    }
  };
  try {
    for (const userId of [...new Set(input.addOutsiders)]) {
      if (already.has(userId)) continue;
      const member = await putProjectMember(db, viewer, permissions, proposal.projectId, userId, contributor);
      const [created] = await db
        .select({ createdAt: projectMembers.createdAt })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, proposal.projectId), eq(projectMembers.userId, userId)));
      added.push({ userId, createdAt: created!.createdAt });
      log("posta: Contributor aggiunto per una proposta della posta", {
        proposalId: id,
        projectId: proposal.projectId,
        userId: member.userId,
        byUserId: viewer.id,
      });
    }
  } catch (err) {
    await undo();
    if (err instanceof RoleRuleError) return { ok: false, error: "rule", rule: err };
    throw err;
  }
  // In un finally: anche se la conferma LANCIA, i Contributor aggiunti qui
  // non restano (review F2, punto 6).
  let confirmed = false;
  try {
    await afterMembersAdded?.();
    const result = await confirmMailProposal(db, viewer, id, input, lang);
    confirmed = result.ok && result.status === "confirmed";
    return result;
  } finally {
    if (!confirmed) await undo();
  }
}

async function presetRoleIdOf(db: Db, key: string): Promise<string> {
  const [row] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, key));
  if (!row) throw new Error(`ruolo preset ${key} assente`);
  return row.id;
}
