import { currentViaClient } from "../mcp/via-client.js";
import { viaAppNameSql, viaAppOf } from "./via-oauth-app.js";
import { currentOAuthScope, projectDecisions, recordDecision, tickets, users, type Db } from "@stubwise/db";
import type {
  DecisionAutomation,
  DecisionPatch,
  DecisionSource,
  ProjectDecision,
  ProjectPermission,
} from "@stubwise/shared";
import { wouldCycle } from "@stubwise/shared";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { automationOriginsOf, runIdOfDecisionRef } from "./automation-origin.js";
import { randomUUID } from "node:crypto";

/**
 * LETTURA E SCRITTURA MANUALE del registro decisioni (Fase 5) — il lato HTTP.
 *
 * Le decisioni AUTOMATICHE non passano di qui: le scrivono i writer nella stessa
 * transazione dell'evento che le origina (`./questions.ts`, `./jobs.ts`,
 * `./pulse.ts`), che è l'unico modo perché una decisione non sopravviva a un
 * evento annullato. Qui c'è ciò che serve alle superfici che il registro lo
 * LEGGONO — API, Docs, chat, MCP — più la voce che una persona aggiunge a mano.
 *
 * ⚠️ Nessun agente, mai: vale l'invariante della fase (vedi il docblock di
 * `recordDecision` in `@stubwise/db`).
 *
 * ACL: nessuna qui dentro, salvo una. Vedere il progetto e `decisions.record`
 * li dichiara la rotta (`config.access`, hook globale); il permesso di
 * MODIFICARE una voce altrui è una regola di merito e sta in
 * {@link canEditDecision}.
 */

/** Colonne della proiezione pubblica, join con l'autore e col ticket d'origine. */
const DECISION_COLUMNS = {
  id: projectDecisions.id,
  projectId: projectDecisions.projectId,
  source: projectDecisions.source,
  ticketId: projectDecisions.ticketId,
  ticketNumber: tickets.number,
  title: projectDecisions.title,
  context: projectDecisions.context,
  decision: projectDecisions.decision,
  consequences: projectDecisions.consequences,
  decidedByUserId: projectDecisions.decidedByUserId,
  decidedByEmail: users.email,
  decidedAt: projectDecisions.decidedAt,
  supersededById: projectDecisions.supersededById,
  createdAt: projectDecisions.createdAt,
  viaClient: projectDecisions.viaClient,
  // Solo per l'origine di una voce `automation` (fetta 4.2): non esce.
  sourceRef: projectDecisions.sourceRef,
  viaOAuthAppId: projectDecisions.viaOAuthAppId,
  viaAppName: viaAppNameSql(projectDecisions.viaOAuthAppId),
  // Solo per la regola di visibilità del riferimento (ruling R49): non esce.
  ticketRequestedByUserId: tickets.requestedByUserId,
};

type DecisionRow = {
  [K in keyof typeof DECISION_COLUMNS]: K extends "decidedAt" | "createdAt"
    ? Date
    : K extends "ticketNumber"
      ? number | null
      : K extends "source"
        ? DecisionSource
        : K extends "sourceRef"
          ? unknown
          : string | null;
} & { id: string; projectId: string; title: string; decision: string };

/**
 * La proiezione pubblica. `sourceKey`/`sourceRef` restano dentro: sono la
 * meccanica dell'idempotenza, non un dato per chi legge (vedi
 * `projectDecisionSchema`).
 */
function toPublicDecision(row: DecisionRow, origins: Map<string, DecisionAutomation>): ProjectDecision {
  const runId = row.source === "automation" ? runIdOfDecisionRef(row.sourceRef) : null;
  return {
    id: row.id,
    projectId: row.projectId,
    source: row.source,
    ticketId: row.ticketId,
    ticketNumber: row.ticketNumber,
    title: row.title,
    context: row.context,
    decision: row.decision,
    consequences: row.consequences,
    // Autore ed email vengono dallo STESSO left join: o ci sono entrambi, o la
    // decisione è di un utente cancellato (o di nessuno) e l'attore è null.
    decidedBy:
      row.decidedByUserId && row.decidedByEmail
        ? { id: row.decidedByUserId, email: row.decidedByEmail }
        : null,
    decidedAt: row.decidedAt.toISOString(),
    supersededById: row.supersededById,
    createdAt: row.createdAt.toISOString(),
    viaClaudeCode: row.decidedByUserId !== null && row.viaClient === "claude_code",
    // Sviluppo prodotti, fetta 4.2 (D11): «registrata dall'automazione …», derivato da `source_ref`.
    automation: runId ? (origins.get(runId) ?? null) : null,
    viaApp: viaAppOf(row.viaOAuthAppId, row.viaAppName, row.decidedByUserId !== null),
  };
}

/**
 * Le decisioni di un progetto, dalla più recente. `source` filtra per sorgente.
 *
 * LEFT JOIN su utenti e ticket, non INNER: `decided_by_user_id` e `ticket_id`
 * sono ON DELETE SET NULL proprio perché la decisione deve sopravvivere a chi
 * l'ha presa e al ticket da cui è nata — un inner join le farebbe sparire
 * esattamente nel caso in cui lo storico serve di più.
 */
export async function listProjectDecisions(
  db: Db,
  projectId: string,
  options: {
    limit: number;
    source?: DecisionSource;
    /**
     * Chi legge (ruling R49): senza `tickets.view_all` il riferimento a un
     * ticket altrui (`ticketId`, `ticketNumber`) si toglie dalla voce — la
     * decisione resta, è un fatto del progetto; il ticket da cui è nata no,
     * come non lo vedrebbe dall'elenco ticket. Assente = nessun filtro.
     */
    viewer?: { userId: string; permissions: ReadonlySet<string> };
    /**
     * Sviluppo prodotti, fetta 7: le voci DOPO questa (l'id dell'ultima della
     * pagina prima), nell'ordine dell'elenco. Le voci non si cancellano, quindi
     * l'id è stabile; uno che non c'è o è di un altro progetto è `invalid_cursor`.
     */
    before?: string;
  },
): Promise<ProjectDecision[] | "invalid_cursor"> {
  const conditions: SQL[] = [eq(projectDecisions.projectId, projectId)];
  if (options.source) conditions.push(eq(projectDecisions.source, options.source));
  if (options.before) {
    const [anchor] = await db
      .select({ id: projectDecisions.id })
      .from(projectDecisions)
      .where(and(eq(projectDecisions.projectId, projectId), eq(projectDecisions.id, options.before)));
    if (!anchor) return "invalid_cursor";
    // Il keyset nell'ordine dell'elenco, con la data riletta dal DB (nessun arrotondamento del JS).
    conditions.push(
      sql`(${projectDecisions.decidedAt}, ${projectDecisions.id}) < (select a.decided_at, a.id from project_decisions a where a.id = ${anchor.id})`,
    );
  }
  const rows = await db
    .select(DECISION_COLUMNS)
    .from(projectDecisions)
    .leftJoin(users, eq(users.id, projectDecisions.decidedByUserId))
    .leftJoin(tickets, eq(tickets.id, projectDecisions.ticketId))
    .where(and(...conditions))
    // `id` come spareggio: due decisioni possono avere lo stesso `decided_at`
    // (una data inserita a mano, o due writer nello stesso istante).
    .orderBy(desc(projectDecisions.decidedAt), desc(projectDecisions.id))
    .limit(options.limit);
  const origins = await automationOriginsOf(db, rows.map((r) => (r.source === "automation" ? runIdOfDecisionRef(r.sourceRef) : null)));
  return rows.map((row) => forViewer(toPublicDecision(row as DecisionRow, origins), row, options.viewer));
}

/** R49: senza `tickets.view_all` il riferimento a un ticket altrui si toglie dalla voce. */
function forViewer(
  decision: ProjectDecision,
  row: { ticketId: string | null; ticketRequestedByUserId: string | null },
  viewer: { userId: string; permissions: ReadonlySet<string> } | undefined,
): ProjectDecision {
  if (!viewer || viewer.permissions.has("tickets.view_all") || row.ticketId === null || row.ticketRequestedByUserId === viewer.userId) {
    return decision;
  }
  return { ...decision, ticketId: null, ticketNumber: null };
}

/** Una decisione per id dentro un progetto, o `null`. */
export async function getProjectDecision(
  db: Db,
  projectId: string,
  decisionId: string,
  /** Chi legge (R49, come l'elenco); assente = nessun filtro. */
  viewer?: { userId: string; permissions: ReadonlySet<string> },
): Promise<ProjectDecision | null> {
  const [row] = await db
    .select(DECISION_COLUMNS)
    .from(projectDecisions)
    .leftJoin(users, eq(users.id, projectDecisions.decidedByUserId))
    .leftJoin(tickets, eq(tickets.id, projectDecisions.ticketId))
    .where(and(eq(projectDecisions.projectId, projectId), eq(projectDecisions.id, decisionId)));
  if (!row) return null;
  const origins = await automationOriginsOf(db, [row.source === "automation" ? runIdOfDecisionRef(row.sourceRef) : null]);
  return forViewer(toPublicDecision(row as DecisionRow, origins), row, viewer);
}

/**
 * Aggiunge una voce SCRITTA A MANO da una persona.
 *
 * `sourceKey` è un uuid generato qui: una voce manuale non ha un evento a cui
 * essere idempotente — è un atto, e due volte è due decisioni. Passa comunque
 * da {@link recordDecision} e non da un insert suo, così l'unica porta di
 * scrittura del registro resta una.
 */
export async function createManualDecision(
  db: Db,
  input: {
    projectId: string;
    authorId: string;
    title: string;
    decision: string;
    context?: string;
    consequences?: string;
    ticketId?: string;
    decidedAt?: string;
    /** Fetta 4: la decisione che questa SUPERA (dello stesso progetto). */
    supersedesId?: string;
    /** Chi scrive, coi permessi nel progetto: superare una voce è MODIFICARLA ({@link canEditDecision}). */
    actor: DecisionActor;
  },
): Promise<
  | { ok: true; decision: ProjectDecision }
  | { ok: false; error: "invalid_supersede" | "forbidden" | "already_superseded" }
> {
  // Nella stessa transazione: la nuova voce e il «superata da» della vecchia
  // (come nel prototipo, `recordDecision`). Una voce appena nata non ha
  // successori, quindi il legame non può chiudere un giro. Segnare la vecchia
  // come superata la modifica: serve `canEditDecision` su di LEI, e una voce
  // già superata non si supera una seconda volta (si supera la successiva).
  const result = await db.transaction(async (tx) => {
    if (input.supersedesId) {
      const [old] = await tx
        .select({
          id: projectDecisions.id,
          decidedByUserId: projectDecisions.decidedByUserId,
          supersededById: projectDecisions.supersededById,
        })
        .from(projectDecisions)
        .where(
          and(
            eq(projectDecisions.id, input.supersedesId),
            eq(projectDecisions.projectId, input.projectId),
          ),
        )
        .for("update");
      if (!old) return { error: "invalid_supersede" as const };
      if (
        !canEditDecision(
          { decidedBy: old.decidedByUserId ? { id: old.decidedByUserId } : null },
          input.actor,
        )
      ) {
        return { error: "forbidden" as const };
      }
      if (old.supersededById) return { error: "already_superseded" as const };
    }
    const row = await recordDecision(tx, {
      projectId: input.projectId,
      source: "manual",
      sourceKey: `manual:${randomUUID()}`,
      ...(input.ticketId ? { ticketId: input.ticketId } : {}),
      title: input.title,
      ...(input.context ? { context: input.context } : {}),
      decision: input.decision,
      ...(input.consequences ? { consequences: input.consequences } : {}),
      decidedByUserId: input.authorId,
      ...(input.decidedAt ? { decidedAt: new Date(input.decidedAt) } : {}),
    });
    // `null` = conflitto sull'unique, impossibile con una sourceKey appena
    // generata: se capita è un bug, e va detto invece di restituire una riga finta.
    if (!row) throw new Error("insert della decisione manuale non ha restituito la riga");
    if (input.supersedesId) {
      await tx
        .update(projectDecisions)
        .set({ supersededById: row.id })
        .where(eq(projectDecisions.id, input.supersedesId));
    }
    return { id: row.id };
  });
  if (result.error) return { ok: false, error: result.error };
  const created = await getProjectDecision(db, input.projectId, result.id);
  if (!created) throw new Error("decisione appena creata non rileggibile");
  return { ok: true, decision: created };
}

/** Chi modifica una decisione: id e permessi nel progetto della decisione. */
export interface DecisionActor {
  id: string;
  permissions: ReadonlySet<ProjectPermission>;
}

/**
 * Chi può MODIFICARE una decisione: il suo autore o un maintainer del
 * progetto, cioè chi ne ha `project.settings.manage` (il «maintainer» di prima
 * dei permessi era l'admin d'istanza: il Legacy Member non lo ha).
 *
 * Una decisione senza autore (voce automatica di un utente cancellato) resta
 * modificabile dai soli maintainer: non c'è nessuno a cui restituirla, e
 * lasciarla aperta a chiunque farebbe del registro un wiki.
 */
export function canEditDecision(
  decision: { decidedBy: { id: string } | null },
  actor: DecisionActor,
): boolean {
  return actor.permissions.has("project.settings.manage") || decision.decidedBy?.id === actor.id;
}

/** Esito tipizzato di {@link patchDecision}, mappato a HTTP dalla rotta. */
export type PatchDecisionError =
  | "not_found"
  | "forbidden"
  | "invalid_supersede"
  | "decision_cycle"
  | "decision_immutable";

/** I campi di TESTO di una decisione: quelli che solo una voce `manual` espone. */
const TEXT_FIELDS = ["title", "decision", "context", "consequences"] as const;

export type PatchDecisionResult =
  | { ok: true; decision: ProjectDecision }
  | { ok: false; error: PatchDecisionError };

/**
 * Modifica una decisione: correzione del testo, o "segnala come superata"
 * (`supersededById`).
 *
 * SEMANTICA PATCH: i campi assenti restano invariati, quelli esplicitamente
 * `null` si azzerano. `title` e `decision` non sono azzerabili — sono NOT NULL
 * e sono la decisione stessa.
 *
 * `supersededById` deve puntare a una decisione DELLO STESSO PROGETTO e diversa
 * da questa: un registro in cui una voce supera sé stessa, o una di un altro
 * progetto, non è un registro. La FK da sola non lo impedirebbe.
 */
export async function patchDecision(
  db: Db,
  input: {
    projectId: string;
    decisionId: string;
    actor: DecisionActor;
    patch: DecisionPatch;
  },
): Promise<PatchDecisionResult> {
  const current = await getProjectDecision(db, input.projectId, input.decisionId);
  if (!current) return { ok: false, error: "not_found" };
  if (!canEditDecision(current, input.actor)) return { ok: false, error: "forbidden" };

  const { patch } = input;

  /**
   * IMMUTABILITÀ DEL TESTO DELLE VOCI AUTOMATICHE — invariante, non permesso.
   *
   * Il registro decisioni è la parte FATTUALE della fase 5: il brief
   * settimanale e i riassunti "in breve" sono narrativa (generata,
   * rigenerabile, sbagliabile), il registro è ciò che si cita senza
   * riverificarlo — ed è per questo che il brief regge, perché non si appoggia
   * a sua volta su prosa riscrivibile. Una voce automatica dice "a QUESTA
   * domanda, QUESTA persona ha risposto QUESTO": il suo testo viene da un
   * template i18n su un evento realmente accaduto, e riscriverlo — foss'anche
   * da parte di chi ha risposto — non corregge un fatto, lo sostituisce.
   *
   * Il controllo è quindi sul `source` e NON sul ruolo: nemmeno un maintainer
   * riscrive un `ask_user`. Quello che resta ammesso a tutti quelli che
   * passano `canEditDecision` è `supersededById`, perché "questa scelta è
   * stata superata" è un fatto NUOVO che si aggiunge — e infatti la voce
   * superata resta in elenco, marcata, invece di sparire.
   *
   * Chi vuole raccontare una decisione con parole proprie apre una voce
   * `manual`: quelle sì, sono sue e le corregge.
   */
  if (current.source !== "manual" && TEXT_FIELDS.some((field) => patch[field] !== undefined)) {
    return { ok: false, error: "decision_immutable" };
  }
  // Controllo e scrittura nella STESSA transazione, sotto un lock del
  // progetto: due «superata da» incrociati in parallelo (A da B, B da A)
  // leggerebbero entrambi una catena senza giro e lo chiuderebbero insieme.
  const refused = await db.transaction(async (tx): Promise<PatchDecisionError | null> => {
    if (patch.supersededById !== undefined && patch.supersededById !== null) {
      if (patch.supersededById === input.decisionId) return "invalid_supersede";
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`decision-chain:${input.projectId}`}))`,
      );
      const chain = await tx
        .select({ id: projectDecisions.id, supersededById: projectDecisions.supersededById })
        .from(projectDecisions)
        .where(eq(projectDecisions.projectId, input.projectId));
      if (!chain.some((d) => d.id === patch.supersededById)) return "invalid_supersede";
      // Una catena, mai un giro (`wouldCycle` di `@stubwise/shared`, fetta 4).
      if (wouldCycle(chain, input.decisionId, patch.supersededById)) return "decision_cycle";
    }
    await tx
      .update(projectDecisions)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.decision !== undefined ? { decision: patch.decision } : {}),
        ...(patch.context !== undefined ? { context: patch.context } : {}),
        ...(patch.consequences !== undefined ? { consequences: patch.consequences } : {}),
        ...(patch.supersededById !== undefined ? { supersededById: patch.supersededById } : {}),
        // D4: una modifica da Claude Code segna la voce (un UPDATE non prende il DEFAULT),
        // ma SOLO se chi la fa è l'autore: «via Claude Code» sta accanto al suo nome, e
        // la modifica di un altro non deve leggersi come sua (revisione del lotto 1, I4).
        ...(currentViaClient() && current.decidedBy?.id === input.actor.id ? { viaClient: currentViaClient() } : {}),
        // «via <app>» (fetta 6): la stessa regola, per il token di un'app esterna.
        ...(currentOAuthScope() && current.decidedBy?.id === input.actor.id ? { viaOAuthAppId: currentOAuthScope()!.appId } : {}),
      })
      .where(eq(projectDecisions.id, input.decisionId));
    return null;
  });
  if (refused) return { ok: false, error: refused };

  const updated = await getProjectDecision(db, input.projectId, input.decisionId);
  if (!updated) return { ok: false, error: "not_found" };
  return { ok: true, decision: updated };
}
