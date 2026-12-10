import {
  applyClosure,
  backlogItemRequesters,
  CLOSURE_BUSY_REASONS,
  closures,
  countsTowardAutoCapSql,
  PROPOSAL_CLOSURE_TITLE_MAX,
  emailMessages,
  projectAccess,
  projectAccessRowCounts,
  projects,
  roles,
  suggestClosure,
  tickets,
  type ClosureSourceRef,
  type ClosureTarget,
  type Db,
  type ThreadClosureTarget,
} from "@stubwise/db";
import { mailProposalCloseExecutor, publishNotification, userIdsWithPermission, type NotificationEvent } from "@stubwise/notifications";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getContentLanguage } from "../settings.js";
import type { ClassifyLogger } from "./classify.js";

/** `ClosureAppliedEvent` del pezzo A (`packages/notifications/src/format.ts`), dall'unione esportata. */
type ClosureAppliedEvent = Extract<NotificationEvent, { kind: "closure.applied" }>;

/**
 * CHIUSURE AUTOMATICHE DALLA POSTA (`docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §2.1, §3, §5; pezzo C del piano). La classificazione di una mail mostra al
 * modello le voci APERTE del suo thread (le proposte da decidere, e le task e
 * le richieste nate da proposte confermate del thread), ognuna con un id
 * CORTO (`P1`, `T1`, `R1`) mappato qui: il modello non vede né scrive uuid.
 * Il modello risponde `resolutions`: le voci che QUESTA mail dice fatte.
 *
 * Il modello PROPONE, il codice DECIDE (la stessa dottrina dell'intake):
 * - un id che non è fra quelli mostrati si scarta; al più
 *   {@link CLOSURES_MAX_PER_MAIL} voci per mail;
 * - si chiude da sola solo una voce `high`, entro il TETTO di
 *   {@link CLOSURES_MAX_AUTO_PER_MAIL} chiusure automatiche per mail e di
 *   {@link CLOSURES_MAX_AUTO_PER_THREAD} per thread in 24 ore, con
 *   `CLOSURES_AUTO` acceso, e se la rivalidazione di `applyClosure` passa
 *   (che rifà anche «la voce è del thread di questa mail»: un id mostrato ma
 *   non del thread non esiste, per costruzione);
 * - il resto diventa una card «Sembra fatta» (`suggestClosure`), tranne `low`
 *   su una proposta ancora aperta: la proposta è già una card davanti a qualcuno.
 * Il mittente NON conta (scelta 1 del maintainer): la difesa contro una mail
 * ostile è il legame col thread più il tetto. E si chiude da sola solo una voce
 * del thread della STESSA casella (`sameMailboxThread`): il legame per
 * Message-ID fra caselle lo può falsificare il mittente, quindi vale solo per
 * il contesto e per le card.
 *
 * Una PROPOSTA della posta chiusa da sola (3 dic 2026, decisione del
 * maintainer) non finisce più `ignored`: esegue tutte le sue azioni come
 * «Già fatta» (`mailProposalCloseExecutor` di `@stubwise/notifications`,
 * passato ad `applyClosure`), senza persona. Ciò che nasce chiuso ha la sua
 * riga `closures` (in «Chiuse da sole», con «Riapri»), fuori dai tetti, e
 * nessuna notifica. Se non si può eseguire (nessun progetto, progetto
 * archiviato, azione che fallisce) ripiega sull'esito di prima, con una riga
 * di log che porta solo id e il codice del motivo.
 *
 * ⚠️ Nessun testo della mail né del modello esce di qui: le righe di
 * `closures` dicono quale voce e da quale mail, la notifica è un template
 * (codice e titolo della voce), i log portano solo id.
 */

/** Al più tante voci per mail: le altre si scartano (§3). */
export const CLOSURES_MAX_PER_MAIL = 5;
/** Al più tante chiusure AUTOMATICHE per mail (§2.1); dalla terza in poi, card. */
export const CLOSURES_MAX_AUTO_PER_MAIL = 2;
/**
 * Al più tante chiusure AUTOMATICHE per THREAD (della stessa casella) in
 * {@link CLOSURES_THREAD_WINDOW_HOURS} ore, oltre al tetto per mail: una
 * raffica di mail nello stesso thread non chiude più di così. Oltre, card.
 */
export const CLOSURES_MAX_AUTO_PER_THREAD = 2;
export const CLOSURES_THREAD_WINDOW_HOURS = 24;
/** Quante voci del thread entrano nel prompt (le più vecchie per prime: l'ordine di `closureTargetsOfThread`). */
export const CLOSURES_MAX_SHOWN = 20;

/**
 * Il campo del modello. MAI la causa di una classificazione fallita: un valore
 * fuori vocabolario vale `[]`, e una lista più lunga di
 * {@link CLOSURES_MAX_PER_MAIL} si tronca invece di far fallire il parse.
 */
export const resolutionsSchema = z
  .preprocess(
    (value) => (Array.isArray(value) ? value.slice(0, CLOSURES_MAX_PER_MAIL) : value),
    z.array(z.object({ target: z.string(), confidence: z.enum(["high", "low"]) })).max(CLOSURES_MAX_PER_MAIL),
  )
  .catch([])
  .default([]);
export type Resolution = { target: string; confidence: "high" | "low" };

/**
 * Le regole della confidenza in più, uguali nei tre prompt che la chiedono
 * (classificazione, rilettura, backfill; 10 dic 2026, misurato su Stucchi e
 * su WIL2 «Organizzato per mercoledì alle 10»: senza un perché la confidenza
 * oscillava del 25-30% anche su casi chiari). `reason` viene PRIMA di
 * `confidence` nella forma della risposta, così il modello ragiona prima di
 * scegliere; gli schemi Zod non lo dichiarano, quindi lo scartano: non si
 * salva, non si mostra, non va nei log (cita le mail). Non allentano il resto:
 * un piano, una promessa, un «grazie» restano non prove. Dal 10 dic 2026
 * anche «c'è già / esiste già» detto dal titolare su QUELLA voce è esplicito;
 * generico, al condizionale o in dubbio resta `low`.
 */
export const CLOSURE_CONFIDENCE_RULES: readonly string[] = [
  "  Whoever writes it (a colleague, the client, the mailbox owner), a statement that the work is done counts the same.",
  "  Also explicit, even without the words \"done\" or \"resolved\": the mailbox owner saying in the first person that they did or sent",
  "  exactly the thing the item asks for; and, ONLY when the item itself is to arrange, schedule or send something, that they arranged",
  "  or scheduled it (\"organised for Wednesday at 10\" for the item \"Schedule the follow-up call\"). Scheduling an event or a piece of work",
  "  that has still to happen is a plan, not evidence (\"organised for Wednesday\" for the item \"Alignment call\", \"deploy scheduled for",
  "  Friday\" for the item \"Deploy the release\"); sending only a part (\"the first draft\") is a partial step.",
  // «C'è già» (10 dic 2026, scelta del maintainer, il caso Meeting Hub): esplicito solo su QUELLA voce e senza dubbio.
  "  Also explicit: the mailbox owner saying in the first person that what the item or action asks for already exists or already works",
  "  that way, recognisably about THAT item (\"the mail with the link in manual publishing is already there: just tick 'send notification'\"",
  "  for the item \"Mail with the link also in manual publishing\"). Not explicit, so low: a generic remark",
  "  (\"maybe there is already something like that\") or a conditional or doubtful one (\"it should already be there\",",
  "  \"perhaps it already exists, I'll check\").",
  "  The work done in a different way counts only when the description shown in the item explicitly allows that way.",
  "  A confirmation THAT IT IS DONE (or working) by the person who asked for it is explicit; agreeing to the plan (\"ok, go ahead\") is not.",
];

/**
 * Il perché della confidenza (10 dic 2026): una riga a sé, da mettere DOPO le
 * non prove, così non spezza le liste dei prompt. `reason` precede
 * `confidence` nella forma della risposta; gli schemi lo scartano.
 */
export const CLOSURE_REASON_RULE = "- reason: one short sentence in English that quotes the evidence; write it BEFORE choosing confidence.";

/** Una voce del thread come entra nel prompt: col suo id corto (e, per un'azione di una proposta, il suo indice). */
export interface ShownClosureTarget extends ThreadClosureTarget {
  shortId: string;
  /** Chiusura per azione (0263): l'indice dell'azione in `classification.actions`; assente = la voce intera. */
  actionIndex?: number;
}

const PREFIX: Record<ThreadClosureTarget["kind"], string> = { email_proposal: "P", task: "T", request: "R" };

/**
 * Le voci da mostrare: solo le APERTE (una chiusa non si risolve due volte),
 * al più {@link CLOSURES_MAX_SHOWN}, con un id corto stabile per tipo
 * nell'ordine dato.
 *
 * Chiusura per azione (0263): una proposta con due o più azioni si mostra con
 * una riga per azione ANCORA aperta (non in `doneActions`), `P1.2` per
 * l'azione di indice 1, col suo testo e il contesto della mail; un'azione
 * senza testo non si mostra. Con una sola azione resta `P1`.
 * `prefix: "X"`: le voci di ALTRI thread (0263, parte A), una numerazione
 * sola per ogni tipo (`X1`, `X2.1`…).
 */
export function shortIdsFor(targets: readonly ThreadClosureTarget[], opts: { prefix?: "X" } = {}): ShownClosureTarget[] {
  const counters: Record<string, number> = {};
  const out: ShownClosureTarget[] = [];
  for (const t of targets.filter((x) => x.open).slice(0, CLOSURES_MAX_SHOWN)) {
    const prefix = opts.prefix ?? PREFIX[t.kind];
    counters[prefix] = (counters[prefix] ?? 0) + 1;
    const base = `${prefix}${counters[prefix]}`;
    const labels = t.kind === "email_proposal" ? (t.actionLabels ?? []) : [];
    if (labels.length < 2) {
      out.push({ ...t, shortId: base });
      continue;
    }
    const done = new Set(t.doneActions ?? []);
    labels.forEach((label, index) => {
      if (done.has(index) || label === "") return;
      out.push({ ...t, shortId: `${base}.${index + 1}`, actionIndex: index, title: actionTitle(label, t.context ?? "") });
    });
  }
  return out;
}

/** Il testo di un'azione con il contesto della mail, se ce ne sta un pezzo leggibile (la regola di `proposalClosureTitle`). */
export function actionTitle(label: string, context: string): string {
  const head = label.slice(0, PROPOSAL_CLOSURE_TITLE_MAX);
  if (!context || PROPOSAL_CLOSURE_TITLE_MAX - head.length < 40) return head;
  return `${head} — context: ${context}`.slice(0, PROPOSAL_CLOSURE_TITLE_MAX);
}

/** Le righe dell'elenco per il prompt (vanno FRA i delimitatori: i titoli nascono da email). */
export function closureTargetLines(shown: readonly ShownClosureTarget[], clean: (text: string) => string): string[] {
  return shown.map((t) => {
    const what =
      t.actionIndex !== undefined
        ? "proposed action"
        : t.kind === "email_proposal"
          ? "open proposal"
          : t.kind === "task"
            ? `task ${t.code ?? ""}`.trim()
            : `request ${t.code ?? ""}`.trim();
    // Il tetto lungo solo per una proposta (le sue azioni più il contesto); task e richieste restano a 200.
    return `- ${t.shortId} | ${what} | ${clean(t.title.slice(0, t.kind === "email_proposal" ? PROPOSAL_CLOSURE_TITLE_MAX : 200))} | status: ${t.status}`;
  });
}

/**
 * Le chiusure automatiche già fatte da questa mail (una riclassificazione dopo
 * «Quale progetto?» non riapre il tetto). Una per voce chiusa: le righe di ciò
 * che è NATO chiuso dall'esecuzione di una proposta (3 dic 2026,
 * `countsTowardAutoCapSql`) non contano, la proposta conta una volta sola. E
 * anche chiusa a pezzi (0263, più righe per azione con la stessa mail) conta
 * una volta: si conta per voce e per mail, non per riga.
 */
export async function autoClosuresOfMail(db: Db, emailMessageId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct (${closures.targetKind}, ${closures.targetId}, ${closures.sourceRef}))::int` })
    .from(closures)
    .where(and(eq(closures.source, "email"), eq(closures.sourceRef, emailMessageId), eq(closures.auto, true), countsTowardAutoCapSql));
  return row?.n ?? 0;
}

/**
 * Le chiusure automatiche delle ultime {@link CLOSURES_THREAD_WINDOW_HOURS}
 * ore venute da una mail dello stesso thread (stessa casella) di questa,
 * contando anche quelle poi riaperte: il tetto non si riapre con «Riapri».
 * Come per la mail, le righe di ciò che è nato chiuso non contano.
 */
export async function autoClosuresOfThread(db: Db, emailMessageId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct (${closures.targetKind}, ${closures.targetId}, ${closures.sourceRef}))::int` })
    .from(closures)
    .innerJoin(emailMessages, eq(emailMessages.id, closures.sourceRef))
    .where(
      and(
        eq(closures.source, "email"),
        eq(closures.auto, true),
        countsTowardAutoCapSql,
        sql`${closures.decidedAt} >= now() - make_interval(hours => ${CLOSURES_THREAD_WINDOW_HOURS})`,
        sql`(${emailMessages.accountId}, ${emailMessages.threadId}) = (select m.account_id, m.thread_id from ${emailMessages} m where m.id = ${emailMessageId})`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Chi riceve `closure.applied` (§2.4, la stessa regola della card): chi ha il
 * permesso di chiudere la voce nel progetto (`tickets.edit` per una task,
 * `backlog.edit` per una richiesta) ED è l'assegnatario della task, un
 * richiedente della richiesta o un destinatario della mail (mittente, to, cc,
 * la casella: gli stessi da cui la classificazione trova i candidati). Se
 * nessuno di loro ha il permesso, i Project Lead del progetto (preset
 * `project_lead`, membri espliciti o di workspace).
 *
 * Un progetto ARCHIVIATO non ha pubblico (nessuno, nemmeno i Project Lead):
 * come l'elenco del server.
 *
 * ⚠️ GEMELLO: il server calcola lo stesso pubblico per l'elenco delle card
 * (`GET /api/closures`, pezzo B). Il worker non può importare dal server: chi
 * cambia la regola la cambia in tutt'e due.
 */
export async function closureAudience(
  db: Db,
  params: { target: ClosureTarget & { kind: "task" | "request" }; mailRecipientIds: readonly string[] },
): Promise<string[]> {
  const { target } = params;
  const [project] = await db.select({ archivedAt: projects.archivedAt }).from(projects).where(eq(projects.id, target.projectId));
  if (!project || project.archivedAt) return [];
  const permission = target.kind === "task" ? "tickets.edit" : "backlog.edit";
  const holders = new Set(await userIdsWithPermission(db, permission, target.projectId));
  const people = new Set<string>(params.mailRecipientIds);
  if (target.kind === "task") {
    const [row] = await db.select({ assigneeId: tickets.assigneeId }).from(tickets).where(eq(tickets.id, target.id));
    if (row?.assigneeId) people.add(row.assigneeId);
  } else {
    const rows = await db.select({ userId: backlogItemRequesters.userId }).from(backlogItemRequesters).where(eq(backlogItemRequesters.itemId, target.id));
    for (const r of rows) people.add(r.userId);
  }
  const audience = [...people].filter((id) => holders.has(id));
  if (audience.length > 0) return audience.sort();
  const leads = await db
    .selectDistinct({ id: projectAccess.userId })
    .from(projectAccess)
    .innerJoin(roles, eq(roles.id, projectAccess.roleId))
    .where(and(eq(projectAccess.projectId, target.projectId), eq(roles.presetKey, "project_lead"), projectAccessRowCounts));
  return leads.map((l) => l.id).sort();
}

export interface ApplyResolutionsParams {
  emailMessageId: string;
  resolutions: readonly Resolution[];
  shown: readonly ShownClosureTarget[];
  /** Gli utenti Stubwise fra mittente, to, cc e la casella. */
  mailRecipientIds: readonly string[];
  /** `CLOSURES_AUTO`: spento, ogni chiusura «certa» diventa una card. */
  closuresAuto: boolean;
  /**
   * `closure.applied` per una task o una richiesta chiusa da sola: assente =
   * sì. Il backfill delle chiusure passa `false` (design del backfill §6:
   * nessuna notifica, le chiuse stanno nel blocco «Chiuse da sole»).
   */
  notify?: boolean;
  /** Il giro del backfill (0255): marca le righe che scrive, per il suo rollback. Assente per la posta. */
  backfillRunId?: string;
  logger?: ClassifyLogger;
}

export interface ApplyResolutionsStats {
  applied: number;
  suggested: number;
  dropped: number;
}

/**
 * Le risoluzioni del modello, DOPO la transazione della classificazione e
 * ognuna nella SUA transazione: la classificazione è già scritta e una
 * chiusura che fallisce non la deve disfare; ogni voce ha il suo lock
 * (`applyClosure`), e una transazione corta per voce non tiene ferme le altre.
 * Non lancia: un errore su una voce si logga (con gli id) e si passa alla
 * successiva.
 */
export async function applyResolutions(db: Db, params: ApplyResolutionsParams): Promise<ApplyResolutionsStats> {
  const stats: ApplyResolutionsStats = { applied: 0, suggested: 0, dropped: 0 };
  const logger = params.logger ?? { info: () => {}, warn: () => {}, error: () => {} };
  const groups = groupResolutions(params.resolutions, params.shown, stats);
  if (stats.dropped > 0) logger.warn(`google: mail ${params.emailMessageId}: ${stats.dropped} risoluzioni scartate (id non mostrati)`);
  if (groups.length === 0) return stats;
  // Il limite per mail PRIMA dell'ordinamento, nell'ordine del modello: una
  // proposta che poi non fa niente (low, tetto pieno, chiusure spente) non deve
  // togliere il posto a una task o a una richiesta (seconda review della #186).
  // Si conta per VOCE: più azioni della stessa proposta sono una voce (0263).
  groups.splice(CLOSURES_MAX_PER_MAIL);
  // Le PROPOSTE prima delle task e delle richieste (revisione della #186): una
  // proposta eseguita può toccare una task che la stessa mail chiude
  // (`update_ticket` → in lavorazione). Chiudendo la task DOPO, la sua
  // rivalidazione vede lo stato finale e la riga di chiusura non resta
  // `applied` su una task riaperta. Stabile: fra le proposte, e fra le altre,
  // resta l'ordine del modello. Conseguenza voluta: col tetto pieno, le
  // proposte passano prima delle task e delle richieste.
  groups.sort((a, b) => Number(b.shown.kind === "email_proposal") - Number(a.shown.kind === "email_proposal"));
  // Fra thread (0263, design parte A §4), il freno per gli errori del modello:
  // due o più voci di ALTRI thread `high` nella stessa mail sono un tiro di
  // dado, e nessuna si chiude da sola: diventano suggerimenti.
  const crossHigh = groups.filter((g) => g.shown.crossThread && g.high.length > 0);
  if (crossHigh.length >= 2) {
    for (const g of crossHigh) {
      g.low.push(...g.high);
      g.high = [];
    }
    logger.info(`google: mail ${params.emailMessageId}: ${crossHigh.length} voci di altri thread date per fatte, nessuna chiusa da sola`);
  }
  // E al più UNA voce di un altro thread chiusa da sola per mail.
  let crossBudget = CLOSURES_MAX_CROSS_THREAD_PER_MAIL;

  // Il tetto è il più stretto fra quello della mail e quello del thread nelle ultime 24 ore.
  let budget = Math.min(
    CLOSURES_MAX_AUTO_PER_MAIL - (await autoClosuresOfMail(db, params.emailMessageId)),
    CLOSURES_MAX_AUTO_PER_THREAD - (await autoClosuresOfThread(db, params.emailMessageId)),
  );
  const source: ClosureSourceRef = { kind: "email", emailMessageId: params.emailMessageId };
  // Le azioni di una proposta chiusa da sola: i template (commento, registro) nella lingua dei contenuti.
  const executeProposal = groups.some((g) => g.shown.kind === "email_proposal" && g.high.length > 0)
    ? mailProposalCloseExecutor(await getContentLanguage(db))
    : undefined;
  const backfill = params.backfillRunId ? { backfillRunId: params.backfillRunId } : {};

  for (const g of groups) {
    const { shown } = g;
    const base: ClosureTarget = { kind: shown.kind, id: shown.id, projectId: shown.projectId };
    // Una voce intera ha l'indice -1; per azione, gli indici veri.
    const indices = (list: number[]): ClosureTarget => (g.perAction ? { ...base, actionIndices: list } : base);
    const suggest: number[] = [...g.low];
    try {
      // Solo una voce del thread della STESSA casella, o (0263) una voce di un
      // altro thread con una mail INVIATA, si chiude da sola: una legata per
      // Message-ID (falsificabile dal mittente) resta una card. `applyClosure`
      // lo ricontrolla comunque.
      const canAuto = shown.sameMailboxThread || (shown.crossThread === true && crossBudget > 0);
      if (g.high.length > 0 && params.closuresAuto && budget > 0 && canAuto) {
        const target = indices(g.high);
        const res = await db.transaction((tx) =>
          applyClosure(tx, { target, source, auto: true, actorId: null, ...backfill, ...(target.kind === "email_proposal" && executeProposal ? { executeProposal } : {}) }),
        );
        if (res.ok) {
          budget -= 1;
          if (shown.crossThread) crossBudget -= 1;
          stats.applied += 1;
          logger.info(`google: chiusura automatica ${res.closureId} (${target.kind} ${target.id}${g.perAction ? ` azioni ${g.high.join(",")}` : ""}) dalla mail ${params.emailMessageId}`);
          if (res.execution?.executed === true) logger.info(`google: proposta ${target.id} eseguita come già fatta dalla mail ${params.emailMessageId} (${res.execution.bornClosed} voci nate chiuse)`);
          if (res.execution?.executed === false) logger.warn(`google: proposta ${target.id} chiusa senza eseguire le azioni dalla mail ${params.emailMessageId} (${res.execution.reason})`);
          if (target.kind !== "email_proposal" && params.notify !== false) await notifyApplied(db, { closureId: res.closureId, target: { ...target, kind: target.kind }, shown, mailRecipientIds: params.mailRecipientIds, logger });
        } else if ((CLOSURE_BUSY_REASONS as readonly string[]).includes(res.reason)) {
          // Solo una voce «occupata» resta da decidere a una persona; le altre (già chiusa, fuori dal thread…) niente card.
          suggest.push(...g.high);
        } else {
          logger.info(`google: chiusura di ${target.kind} ${target.id} dalla mail ${params.emailMessageId} non applicata (${res.reason})`);
        }
      } else {
        // `low`, tetto pieno, `CLOSURES_AUTO` spento, il freno fra thread: un suggerimento.
        suggest.push(...g.high);
      }
      if (suggest.length === 0) continue;
      // Il suggerimento: per una task o una richiesta la card di Decide; per una
      // proposta (0263, scelta 2 del maintainer) «Sembra fatta · mail» sulla
      // SUA card o sulla riga dell'azione (`seemsDoneBy`), mai una card a sé.
      const target = indices([...new Set(suggest)].sort((a, b) => a - b));
      const res = await db.transaction((tx) => suggestClosure(tx, { target, source, ...backfill }));
      if (res.ok) {
        stats.suggested += 1;
        logger.info(`google: card di chiusura ${res.closureId} (${target.kind} ${target.id}) dalla mail ${params.emailMessageId}${res.created ? "" : " (unita a una già aperta)"}`);
      } else {
        logger.info(`google: card di chiusura per ${target.kind} ${target.id} dalla mail ${params.emailMessageId} non creata (${res.reason})`);
      }
    } catch (err) {
      logger.error(`google: chiusura di ${base.kind} ${base.id} dalla mail ${params.emailMessageId} fallita: ${err instanceof Error ? err.name : "errore"}`);
    }
  }
  return stats;
}

/** Al più una voce di un ALTRO thread chiusa da sola per mail (0263, design parte A §4). */
export const CLOSURES_MAX_CROSS_THREAD_PER_MAIL = 1;

/**
 * Le risoluzioni del modello raggruppate per VOCE (0263): le azioni di una
 * stessa proposta (`P1.2`, `P1.3`) fanno una voce sola, con gli indici
 * `high` e quelli `low`; una voce intera ha `perAction` falso e l'indice
 * convenzionale -1. Un id sconosciuto si scarta (conta in `dropped`); l'id
 * di base di una proposta mostrata per azione (`P1`) vale tutte le sue azioni
 * aperte. Il primo giudizio su un id vince (come prima).
 */
function groupResolutions(resolutions: readonly Resolution[], shown: readonly ShownClosureTarget[], stats: ApplyResolutionsStats) {
  const byShortId = new Map(shown.map((t) => [t.shortId, t]));
  const byBase = new Map<string, ShownClosureTarget[]>();
  for (const t of shown) {
    if (t.actionIndex === undefined) continue;
    const key = t.shortId.split(".")[0]!;
    byBase.set(key, [...(byBase.get(key) ?? []), t]);
  }
  const groups: { shown: ShownClosureTarget; perAction: boolean; high: number[]; low: number[] }[] = [];
  const seen = new Set<string>();
  for (const r of resolutions) {
    const id = r.target.trim().toUpperCase();
    const hits = byShortId.has(id) ? [byShortId.get(id)!] : (byBase.get(id) ?? []);
    // Un id inventato (o un uuid, un codice, «tutto»): via. Nel log solo il conteggio, mai ciò che ha scritto il modello.
    if (hits.length === 0) {
      stats.dropped += 1;
      continue;
    }
    for (const hit of hits) {
      if (seen.has(hit.shortId)) continue;
      seen.add(hit.shortId);
      let group = groups.find((g) => g.shown.kind === hit.kind && g.shown.id === hit.id);
      if (!group) {
        group = { shown: hit, perAction: hit.actionIndex !== undefined, high: [], low: [] };
        groups.push(group);
      }
      (r.confidence === "high" ? group.high : group.low).push(hit.actionIndex ?? -1);
    }
  }
  return groups;
}

/** `closure.applied` (§5) per una task o una richiesta chiusa da sola: un template, mai testo della mail. */
async function notifyApplied(
  db: Db,
  params: {
    closureId: string;
    target: ClosureTarget & { kind: "task" | "request" };
    shown: ShownClosureTarget;
    mailRecipientIds: readonly string[];
    logger: ClassifyLogger;
  },
): Promise<void> {
  const { target } = params;
  const [project] = await db.select({ code: projects.code }).from(projects).where(eq(projects.id, target.projectId));
  const event: ClosureAppliedEvent = {
    kind: "closure.applied",
    closureId: params.closureId,
    projectId: target.projectId,
    projectCode: project?.code ?? "",
    targetKind: target.kind,
    targetId: target.id,
    targetCode: params.shown.code ?? "",
    targetTitle: params.shown.title,
    source: "email",
    releaseCode: null,
  };
  const onlyUserIds = await closureAudience(db, { target, mailRecipientIds: params.mailRecipientIds });
  const out = await publishNotification(db, event, {
    projectId: target.projectId,
    onlyUserIds,
    ...(target.kind === "task" ? { ticketId: target.id } : {}),
  });
  if (out.failed) params.logger.warn(`google: avviso della chiusura ${params.closureId} non pubblicato`);
}
