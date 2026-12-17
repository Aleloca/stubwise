/**
 * Formattazione PURA delle notifiche in uscita di Stubwise.
 *
 * Questo modulo è la SINGOLA fonte di verità su COME un evento diventa il body
 * postato al webhook (Slack / Discord / JSON generico). Il dispatch effettivo
 * (lettura config, gating, POST best-effort) vive in `./dispatch.ts` e riusa
 * `formatNotification`.
 *
 * ⚠️ LA PUREZZA QUI NON È UNA CONVENZIONE, È UN INVARIANTE VERIFICATO. Questo
 * file sta nel grafo dell'entry client `./pure.ts`, quindi non può importare
 * `@stubwise/db`, `drizzle-orm` o un builtin di Node — né direttamente né
 * attraverso un modulo che importa. Non è una raccomandazione da soppesare:
 * `pure.test.ts` ricostruisce quel grafo e diventa rosso, perché un import di
 * troppo qui rompe il bundle dell'app mobile.
 */

import { t, type Language } from "@stubwise/i18n";
import type { InboxReviewOutcome, PrCycleEvent } from "@stubwise/shared";
import { appUrl } from "@stubwise/shared/app-links";
import { BACKGROUND_THRESHOLD_PAUSE_REASON, docsPauseReasonOf } from "./docs-pause-reason.js";

/** Formato del messaggio: combacia con l'enum DB `notification_format`. */
export type NotificationFormat = "slack" | "discord" | "generic";

/** Lingua dei testi della notifica (riusa il type di `@stubwise/i18n`). */
export type { Language };

/** Nuovo ticket SDK (errore o feedback) appena creato. */
export interface TicketCreatedEvent {
  kind: "ticket.created";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  /** Sorgente SDK: "sdk_error" o "sdk_feedback". */
  source: string;
  ticketUrl: string;
}

/** L'AI ha aperto una PR sul ticket. */
export interface PrOpenedEvent {
  kind: "job.pr_opened";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  prUrl: string;
  ticketUrl: string;
  /** Costo USD del run di fix, se noto. */
  costUsd?: number | null;
  /**
   * Riassunto "in breve" (fase 5): due o tre frasi in linguaggio NON tecnico,
   * generate dall'agente. Assente quando i riassunti sono spenti, quando il run
   * è fallito o — per `job.pr_opened` — quando la PR non è ancora stata
   * revisionata. È testo GENERATO su input non fidato: chi lo rende su una
   * superficie con markup deve escaparlo (vedi `buildInboxBlocks` per Slack).
   */
  summary?: string;
}

/** Il job è in attesa di revisione umana (gate di automazione / soglia effort). */
export interface JobHeldEvent {
  kind: "job.held";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  /** Tipo (ri)classificato dal triage. */
  type: string;
  /** Sforzo stimato 1–5. */
  effort: number;
  ticketUrl: string;
}

/** La PR aperta dall'AI è stata chiusa senza merge: il ticket viene riaperto. */
export interface PrClosedEvent {
  kind: "job.pr_closed";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  prUrl: string;
  ticketUrl: string;
}

/**
 * La pianificazione AI ha prodotto un piano in attesa di approvazione umana
 * (gate `plan_approval_min_effort`): il job è parcheggiato finché un umano
 * approva o rifiuta il piano.
 */
export interface JobPlanReviewEvent {
  kind: "job.plan_review";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  ticketUrl: string;
  /**
   * Riassunto "in breve" (fase 5): due o tre frasi in linguaggio NON tecnico,
   * generate dall'agente. Assente quando i riassunti sono spenti, quando il run
   * è fallito o — per `job.pr_opened` — quando la PR non è ancora stata
   * revisionata. È testo GENERATO su input non fidato: chi lo rende su una
   * superficie con markup deve escaparlo (vedi `buildInboxBlocks` per Slack).
   */
  summary?: string;
}

/**
 * Una singola scelta offerta dalla domanda dell'agente: l'etichetta che l'umano
 * vede sul bottone e, quando serve, la conseguenza che quella scelta comporta.
 */
export interface AgentQuestionOption {
  label: string;
  consequence?: string;
}

/**
 * La pianificazione AI si è fermata su un bivio: l'agente ha posto una domanda
 * strutturata e il job è parcheggiato in `awaiting_input` finché non arriva una
 * risposta.
 *
 * L'evento porta la domanda INTERA (non solo il suo id) perché ogni superficie
 * — inbox web, DM Slack, webhook — deve poterla rendere senza risalire ad
 * `agent_questions`.
 */
export interface JobAwaitingInputEvent {
  kind: "job.awaiting_input";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  ticketUrl: string;
  /** Id della riga `agent_questions`: è l'ancora su cui si risponde. */
  questionId: string;
  /** Round di domanda del run di pianificazione (1 = la prima). */
  round: number;
  question: string;
  /** Da 2 a 4 opzioni, nell'ordine in cui vanno mostrate. */
  options: AgentQuestionOption[];
  /** Indice dell'opzione consigliata dall'agente, se ne ha una. */
  recommendedIndex?: number;
  /** L'agente accetta anche una risposta in testo libero. */
  allowFreeText: boolean;
}

/**
 * Il budget di spesa AI è stato superato: il job resta in pausa finché un umano
 * non lo avvia manualmente per forzare. Lo `scope` indica se il limite sforato è
 * quello del singolo ticket o quello mensile dell'istanza.
 */
export interface JobBudgetHeldEvent {
  kind: "job.budget_held";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  /** Ambito del limite sforato: del singolo ticket o mensile. */
  scope: "ticket" | "monthly";
  /** Limite di spesa USD configurato. */
  limitUsd: number;
  /** Spesa USD effettiva che ha superato il limite. */
  spentUsd: number;
  ticketUrl: string;
}

/** Review AI di una PR completata (automazione PR Review). */
export interface ReviewCompletedEvent {
  kind: "review.completed";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  ticketUrl: string;
  prUrl: string;
  /**
   * Verdetto della review. `null` SOLO quando la review non è arrivata a un
   * verdetto dentro una serie di correzioni automatiche: l'evento porta allora
   * `cycle.stoppedReason === "review_failed"` (ciclo fermato perché la review
   * è fallita). Una review fallita FUORI da una serie non notifica affatto.
   */
  verdict: "approve" | "request_changes" | null;
  /**
   * Riassunto "in breve" (fase 5): due o tre frasi in linguaggio NON tecnico,
   * generate dall'agente. Assente quando i riassunti sono spenti, quando il run
   * è fallito o — per `job.pr_opened` — quando la PR non è ancora stata
   * revisionata. È testo GENERATO su input non fidato: chi lo rende su una
   * superficie con markup deve escaparlo (vedi `buildInboxBlocks` per Slack).
   */
  summary?: string;
  /**
   * Il ciclo di correzione al momento della publish (design correzioni §10):
   * a che giro era e se si è FERMATO al tetto. Un fatto vero solo in quel
   * momento, quindi si scrive nell'evento (non si deriva a lettura).
   * Opzionale: gli eventi pubblicati prima non lo hanno, e le PR non di
   * Stubwise non hanno un ciclo.
   */
  cycle?: PrCycleEvent;
}

/** Il fix AI è fallito. */
export interface JobFailedEvent {
  kind: "job.failed";
  ticketNumber: number;
  ticketTitle: string;
  projectName: string;
  error: string;
  ticketUrl: string;
}

/** Generazione Docs in pausa per limite di utilizzo del provider (nessun ticket). */
export interface DocsLimitPausedEvent {
  kind: "docs.limit_paused";
  projectName: string;
  repositoryName: string;
  /** URL della pagina Docs del repository (al posto del ticketUrl). */
  docsUrl: string;
  /**
   * PERCHÉ la pausa: un codice stabile (`provider_limit` |
   * `background_threshold`, vedi `docsPauseReasonOf` in `./docs-pause-reason.ts`).
   * Resta `string` perché gli eventi pubblicati prima dei codici portano una
   * frase: si legge SEMPRE con `docsPauseReasonOf`, mai per uguaglianza.
   */
  reason: string;
}

/**
 * Il giro notturno dei Docs chiede attenzione (nessun ticket). Due motivi:
 * `plan_oversized` (il piano della notte supera la soglia di run: si esegue
 * comunque, è un avviso) e `item_failing` (un elemento fallisce da 3 notti e
 * non si riprova più da solo). I numeri viaggiano nell'evento perché sono veri
 * SOLO al momento della publish; il testo è sempre un template i18n.
 */
export interface DocsNightlyAttentionEvent {
  kind: "docs.nightly_attention";
  reason: "plan_oversized" | "item_failing";
  repositoryId: string;
  repositoryName: string;
  projectId: string;
  projectName: string;
  /** La notte (data `Europe/Rome`, YYYY-MM-DD). */
  night: string;
  /** URL della pagina Docs del repository (al posto del ticketUrl). */
  docsUrl: string;
  /** `plan_oversized`: commit, pagine da aggiornare e pagine nuove del piano. */
  counts?: { commits: number; candidates: number; newAreas: number };
  /** `plan_oversized`: run pianificati e soglia (`NIGHTLY_ALERT_RUNS`). */
  runs?: number;
  threshold?: number;
  /** `item_failing`: fase e chiave dell'elemento, ultimo errore. */
  phase?: string;
  key?: string;
  lastError?: string;
}

/**
 * Un COLLABORATORE (`member`) ha aperto un bug o una richiesta: avviso agli
 * admin, che altrimenti non lo saprebbero (design MCP per i collaboratori).
 * Tre origini: un `bug` creato dalla route (`ticketId`/`ticketNumber`), una
 * `feature` creata dalla route senza backlog (idem), e una voce del backlog
 * nata o fusa dall'intake del worker (`backlogItemId`, `merged`). `url` lo
 * compone chi pubblica (conosce `PUBLIC_URL`): il ticket o la voce.
 * `requesterEmail` e `title` li scrive un utente: per Slack passano
 * dall'escape ({@link UNTRUSTED_SLACK_PARAMS}). Nessun ticket "ancorato": il
 * ticketId, se c'è, è nell'ancora di publish, non nel tipo.
 */
export interface RequestCreatedEvent {
  kind: "request.created";
  requestKind: "bug" | "feature" | "backlog";
  projectId: string;
  projectName: string;
  title: string;
  requesterEmail: string;
  ticketId?: string;
  ticketNumber?: number;
  backlogItemId?: string;
  /** Solo `backlog`: la richiesta è confluita in una voce già aperta. */
  merged: boolean;
  /** Pagina del ticket o della voce di backlog. */
  url: string;
}

/** Condizione che ha scatenato un alert di monitoraggio (o il suo rientro). */
export type MonitorCondition = "offline" | "cpu" | "mem" | "disk" | "check_down";

/**
 * Un server monitorato ha superato una soglia (CPU/memoria/disco), è andato
 * offline o un suo check è caduto. Evento SENZA ticket: il link porta alla
 * pagina del server nella SPA.
 */
export interface MonitorAlertEvent {
  kind: "monitor.alert";
  serverName: string;
  condition: MonitorCondition;
  /** Descrizione già leggibile, es. "disco al 93% (soglia 90%)". */
  detail: string;
  /** Link alla pagina del server nella nuova app (`app-links`; le card di prima: il web vecchio). */
  url: string;
  /** Il server (additivo, ritiro del web vecchio): chi legge ne deriva il codice da qui, non dall'URL. */
  serverId?: string;
}

/**
 * Area 8, F1: un rilascio è fallito (una run di CI del commit di merge).
 * Evento SENZA ticket: il link porta alla pagina del rilascio.
 */
export interface ReleaseFailedEvent {
  kind: "release.failed";
  projectId: string;
  releaseId: string;
  /** `<PRJ>-V<n>`. */
  releaseCode: string;
  /** Il titolo della PR: lo scrive chi ha aperto la PR (anche fuori da Stubwise). */
  title: string;
  /** Il nome della run fallita (della CI del cliente), se si sa. */
  failedRun: string | null;
  /** Link alla pagina del rilascio nell'app. */
  url: string;
}

/**
 * Area 8, F2: i tipi del CATALOGO degli avvisi (iscrizioni per progetto).
 * Eventi SENZA ticket; il link porta alla pagina dell'oggetto nell'app.
 */
interface ReleaseEventBase {
  projectId: string;
  releaseId: string;
  /** `<PRJ>-V<n>`. */
  releaseCode: string;
  /** Il titolo della PR: lo scrive chi ha aperto la PR (anche fuori da Stubwise). */
  title: string;
  url: string;
}
/** Un rilascio è nato (il merge sul ramo di rilascio). */
export interface ReleaseMergedEvent extends ReleaseEventBase {
  kind: "release.merged";
}
/** Le run di CI di un rilascio sono tutte riuscite. */
export interface ReleaseSucceededEvent extends ReleaseEventBase {
  kind: "release.succeeded";
}
interface PrEventBase {
  projectId: string;
  repositoryName: string;
  prNumber: number;
  prUrl: string;
  /** Il titolo della PR (scritto da chi l'ha aperta). */
  title: string;
  /**
   * Il pannello della PR nell'app: `/#/p/<PRJ>/releases?pr=<repositoryId>%23<n>`
   * (l'id della vista della PR è `repositoryId#numero`, univoco anche con più
   * repository; `#` codificato perché sta dentro l'hash — richiesta di 94).
   */
  url: string;
}
/** Una PR è stata aperta su un repository collegato (≠ `job.pr_opened`, la PR di un fix di Stubwise). */
export interface PrAlertOpenedEvent extends PrEventBase {
  kind: "pr.opened";
  /** La chiave della PR per l'«una volta per PR» (con `prNumber`): non dipende da `PUBLIC_URL` (review F2). */
  repositoryId?: string;
}
/** L'analisi di una PR ha trovato problemi. */
export interface PrAnalysisIssuesEvent extends PrEventBase {
  kind: "pr.analysis_issues";
}
/** Claude ha spinto una correzione sul ramo di una PR di un collega. */
export interface PrCorrectedEvent extends PrEventBase {
  kind: "pr.corrected";
}
/** La nota di rilascio di un repository è stata scritta (giro notturno). */
export interface DocsReleaseNoteEvent {
  kind: "docs.release_note";
  projectId: string;
  repositoryName: string;
  /** Il titolo della nota. */
  title: string;
  url: string;
}
/** Area 8, F3: una richiesta nata da una conversazione di Support. */
export interface SupportRequestEvent {
  kind: "support.request";
  projectId: string;
  /** `<PRJ>-R<n>` della richiesta. */
  requestCode: string;
  /** Il titolo della richiesta (scritto dal team o dal triage). */
  title: string;
  /** Il nome dichiarato dal cliente; null = anonimo. */
  customerName: string | null;
  url: string;
}
/**
 * Area 8, F4b: la diagnosi dell'analisi di un server, nel progetto a cui
 * l'analisi ha attribuito il guasto (validato). `title` è il titolo della task
 * (un template, mai il testo del modello).
 */
export interface ServerDiagnosisReadyEvent {
  kind: "server.diagnosis_ready";
  projectId: string;
  serverName: string;
  /** `<PRJ>-<n>` della task nata dalla diagnosi; null senza task (analisi a mano non attribuita). */
  taskCode: string | null;
  /**
   * L'esito (additivo; assente = `attributed`, le card di prima). Le card di
   * un'analisi A MANO vanno anche a chi l'ha chiesta (`analysis_requester`),
   * con ogni esito: non determinata, fallita, bloccata.
   */
  outcome?: "attributed" | "undetermined" | "failed" | "blocked";
  title: string;
  url: string;
  /** Il server (additivo): il client ne deriva il codice `SRV-<n>` a lettura. */
  serverId?: string;
}
/** Gli avvisi del catalogo, insieme: tutti hanno `projectId`, `title` e `url`. */
export type CatalogAlertEvent =
  | ReleaseMergedEvent
  | ReleaseSucceededEvent
  | PrAlertOpenedEvent
  | PrAnalysisIssuesEvent
  | PrCorrectedEvent
  | DocsReleaseNoteEvent
  | SupportRequestEvent
  | ServerDiagnosisReadyEvent;

/** Il server (o il suo check) è rientrato entro le soglie: alert risolto. */
export interface MonitorRecoveredEvent {
  kind: "monitor.recovered";
  serverName: string;
  condition: MonitorCondition;
  /** Descrizione già leggibile, es. "disco rientrato al 72%". */
  detail: string;
  /** Link alla pagina del server nella nuova app (`app-links`; le card di prima: il web vecchio). */
  url: string;
  /** Il server (additivo, ritiro del web vecchio): chi legge ne deriva il codice da qui, non dall'URL. */
  serverId?: string;
}

/**
 * Urgenza di una proposta del pulse: gli stessi valori dell'enum DB
 * `ticket_priority` (che `backlog_items.urgency` riusa). Ridichiarata qui — e
 * non importata — perché questo modulo non deve dipendere da `@stubwise/db`
 * (vedi il docblock in cima).
 */
export type PulseUrgency = "low" | "medium" | "high" | "urgent";

/**
 * Una voce di backlog PROPOSTA dal pulse: l'ancora alla voce più i metadati che
 * spiegano perché sta lì (sono anche ciò che ne ha deciso l'ordine).
 *
 * `urgency` ed `effort` sono nullable come le colonne che li portano: una voce
 * appena nata può non averli ancora.
 *
 * ⚠️ `title` è TESTO NON FIDATO: lo scrive chi ha creato la voce, e le voci
 * nascono anche dai ticket del widget pubblico, cioè da estranei. Non entra mai
 * nella frase della notifica (vedi {@link KEY_FOR_KIND}); sul DM Slack ci arriva
 * come etichetta dell'opzione, ed è `./slack-blocks.ts` a escaparlo — una volta
 * sola.
 */
export interface PulseProposal {
  backlogItemId: string;
  title: string;
  urgency: PulseUrgency | null;
  effort: number | null;
}

/**
 * PULSE PROATTIVO: il progetto è fermo da un po' e il backlog ha voci
 * candidabili. Evento SENZA ticket — è ancorato al PROGETTO — il cui link porta
 * alla pagina backlog.
 *
 * Il payload è modellato sulla DOMANDA della fase 1 ({@link
 * JobAwaitingInputEvent}): `question`, `options`, `recommendedIndex`,
 * `allowFreeText`. Non è un'analogia estetica ma la ragione per cui pannello
 * web, blocchi Slack, modal e schemi condivisi funzionano sul pulse senza una
 * riga di codice in più. Le differenze sono deliberate: `allowFreeText` è
 * SEMPRE `false` (si sceglie una proposta o si archivia, non si scrive), e
 * accanto ci sono i campi propri del pulse.
 */
export interface ProjectPulseEvent {
  kind: "project.pulse";
  /**
   * Identifica QUESTO pulse: è la chiave con cui si ritrovano tutte le copie
   * della stessa notifica quando qualcuno sceglie una proposta. Il pulse non ha
   * un job dietro, quindi è l'unica ancora disponibile per la propagazione.
   */
  pulseId: string;
  projectName: string;
  /** Pagina backlog del progetto (al posto del ticketUrl). */
  projectUrl: string;
  /** Da quanti giorni il progetto non ha lavoro in corso. */
  idleDays: number;
  question: string;
  /** Una opzione per proposta, nello stesso ordine di {@link proposals}. */
  options: AgentQuestionOption[];
  /** Indice della proposta consigliata dal ranking (di norma la prima). */
  recommendedIndex?: number;
  /** Sempre `false`: dal pulse si sceglie, non si scrive. */
  allowFreeText: false;
  /** Le voci di backlog dietro le opzioni: è ciò su cui agisce "Procedi". */
  proposals: PulseProposal[];
}

/**
 * BRIEF SETTIMANALE (fase 5): il resoconto per non-tecnici di una settimana di
 * progetto. Evento SENZA ticket — ancorato al PROGETTO come {@link
 * ProjectPulseEvent} — ma, a differenza del pulse, puramente INFORMATIVO: non
 * porta una domanda né opzioni, il link porta alla roadmap e le uniche azioni
 * sono quelle d'igiene dell'inbox.
 */
export interface ProjectBriefEvent {
  kind: "project.brief";
  /** Il brief a cui la notifica si riferisce (`project_briefs.id`). */
  briefId: string;
  projectName: string;
  /** Pagina roadmap del progetto (al posto del ticketUrl). */
  projectUrl: string;
  /** Primo giorno del periodo coperto, `YYYY-MM-DD`. */
  periodStart: string;
  /** Ultimo giorno del periodo coperto, `YYYY-MM-DD`. */
  periodEnd: string;
  /**
   * Prima frase di "dove siamo". È testo GENERATO dall'AI su input non fidato
   * (titoli di ticket, commit, messaggi): per Slack passa da
   * {@link escapeSlackMrkdwn} — vedi {@link UNTRUSTED_SLACK_PARAMS}.
   */
  headline: string;
  /**
   * Il brief in markdown, per intero — è ciò che diventa la `section` propria
   * del DM Slack (via {@link eventSummary} e `buildInboxBlocks`, che la escapa)
   * e il campo `summary` del payload webhook.
   *
   * Viaggia NEL payload e non dietro una lettura del database perché le
   * consegne sono asincrone: il poller delle consegne gira minuti dopo, e un
   * DM che dovesse rileggere `project_briefs` mostrerebbe un brief rigenerato
   * nel frattempo invece di quello annunciato. Il prezzo è la copia per
   * destinatario, e per questo chi pubblica lo TRONCA (vedi
   * `BRIEF_EVENT_SUMMARY_MAX_CHARS` nel poller): oltre i 3000 caratteri della
   * `section` Slack non ne verrebbe mostrato nemmeno uno in più.
   */
  summary?: string;
}

/**
 * L'AZIONE ESEGUIBILE dietro UNA opzione di una proposta (fase 6).
 *
 * Unione DISCRIMINATA su `type`, e non un oggetto con tutti i campi opzionali:
 * chi esegue (`apps/server/src/services/google-proposal.ts`, Task 11) fa uno
 * `switch` su `type` e il compilatore gli garantisce che i campi che serve
 * leggere ci sono. Un oggetto piatto lo costringerebbe a controllare a mano
 * ogni combinazione, e la prima dimenticata sarebbe un'azione eseguita a metà.
 *
 * ⚠️ I RIFERIMENTI QUI DENTRO SONO GIÀ STATI RIVALIDATI dal worker
 * (`apps/worker/src/google/classify.ts`, `revalidateProposal`): il progetto è
 * uno di quelli che il routing ammette, il ticket è un ticket APERTO di quel
 * progetto, la data è futura. Non sono quindi "quello che ha detto il modello"
 * ma "quello che il codice ha riconosciuto". Chi esegue li ricontrolla comunque
 * — fra la proposta e la conferma passano ore e un ticket può sparire — ma
 * parte da referenti veri, non da testo di una email.
 *
 * `ignore` non ha payload: è l'opzione "non fare nulla", che ogni proposta
 * offre come ULTIMA. Esiste come variante e non come assenza di azione perché
 * l'invariante `actions[i] ↔ options[i]` deve reggere anche su di lei.
 */
export type GoogleProposalAction =
  /**
   * Area 6, F2: una TASK, il caso normale della classificazione nuova (le
   * proposte CONDIVISE, `email_proposals.audience = mail_recipients`). La
   * card di una proposta condivisa si decide dal servizio delle proposte
   * condivise (`apps/server/src/services/mail-proposals-decide.ts`), mai
   * dall'esecutore di `google-proposal.ts`.
   */
  | {
      type: "create_task";
      projectId: string;
      title: string;
      body?: string;
      assigneeId?: string;
      /** Una DATA, `YYYY-MM-DD`. */
      dueDate?: string;
    }
  | {
      type: "create_backlog_item";
      projectId: string;
      title: string;
      body?: string;
    }
  | {
      type: "create_milestone";
      projectId: string;
      name: string;
      /** Scadenza ISO. Assente = milestone senza data. */
      dueDate?: string;
    }
  | {
      type: "update_ticket";
      ticketId: string;
      /** Stessi valori dell'enum DB `ticket_status`, ridichiarati (modulo puro). */
      status?: "open" | "triaged" | "in_progress" | "in_review" | "done" | "closed";
      /** Stessi valori dell'enum DB `ticket_priority`. */
      priority?: "low" | "medium" | "high" | "urgent";
    }
  | { type: "comment_ticket"; ticketId: string; body: string }
  | {
      type: "record_decision";
      projectId: string;
      ticketId?: string;
      title: string;
      decision: string;
    }
  /**
   * Il messaggio è in perimetro ma il progetto è AMBIGUO (parità di regole):
   * l'unica cosa sensata da chiedere è a quale progetto appartiene. Eseguirla
   * riassegna il messaggio e lo rimanda alla classificazione, che produrrà una
   * proposta nuova con referenti certi.
   *
   * DEPRECATA in generazione dalla fase 6b — resta eseguibile solo per le
   * card pubblicate prima. Il fan-out per progetto (`email_proposals`, una
   * riga per progetto del perimetro) risponde già alla domanda «di quale
   * progetto è questa mail»: se il perimetro ne contiene più d'uno, nascono
   * più proposte, ciascuna col suo progetto certo — non serve più chiederlo.
   * `apps/worker/src/google/proposal.ts` non la genera più; l'esecutore
   * (`apps/server/src/services/google-proposal.ts`) la esegue ancora, per le
   * card nate prima di questa fase.
   */
  | { type: "choose_project"; projectId: string }
  /**
   * Fase 7b: l'occorrenza di una serie configurata con `action: "reminder"`.
   * Nessun payload: non crea nessun oggetto — la card STESSA è il promemoria,
   * confermarla la archivia con un esito distinguibile da un `ignore`
   * generico (l'utente ha detto "sì, ricordamelo", non "questo non mi
   * interessa").
   */
  | { type: "acknowledge_reminder" }
  /**
   * 17 set 2026: sposta QUESTA proposta di posta su un altro progetto,
   * rifacendone i suggerimenti col contesto di quel progetto.
   *
   * ⚠️ **NON è `choose_project`, ed è deliberato.** Quel nome ha già DUE
   * semantiche opposte (sul padre riapre lo smistamento, sul figlio chiude
   * con `reassigned_project` senza creare niente) che CLAUDE.md vieta
   * esplicitamente di unificare: questa è una TERZA cosa — chiude la riga
   * corrente E CREA quella sul progetto scelto — e aggiungerla a quel nome
   * sarebbe precisamente l'errore che l'invariante esiste per impedire.
   *
   * **Nessun payload**: al momento della publish il progetto di destinazione
   * non è conoscibile — è ciò che l'utente sceglierà. L'opzione persistita è
   * un marcatore di CAPACITÀ (come `acknowledge_reminder`); il progetto
   * arriva alla CONFERMA, in un campo a sé della richiesta. Il ragionamento
   * per esteso sta nel docblock di `inboxGoogleActionSchema`
   * (`@stubwise/shared`), accanto all'invariante che spiega.
   *
   * Generata SOLO sulle proposte di posta FIGLIE (fase 6b): mai sul
   * calendario (uno-a-uno, «di chi è» ha già una risposta sola) e mai sullo
   * smistamento (che ha già `choose_project`).
   */
  | { type: "reassign_project" }
  /**
   * Fase permessi (22 ott 2026): «Passa al progetto». ⚠️ NON si scrive MAI
   * nell'evento (ruling R36: i campi che un client legge su una card si
   * DERIVANO a lettura): il gesto è l'azione d'inbox `hand_to_project`, che il
   * server offre coi permessi ATTUALI del proprietario. Il tipo resta
   * nell'unione solo per rileggere un evento che la portasse (scritto durante
   * lo sviluppo): un'opzione così è sempre spenta e confermarla è
   * `invalid_answer`.
   */
  | { type: "hand_to_project" }
  | { type: "ignore" };

/** Il discriminante di {@link GoogleProposalAction}, per chi deve enumerarlo. */
export type GoogleProposalActionType = GoogleProposalAction["type"];

/**
 * PROPOSTA NATA DALLA POSTA O DAL CALENDARIO (fase 6): una email in perimetro
 * (o un evento del calendario) ha prodotto uno o più modi di dare seguito —
 * aprire una voce di backlog, una milestone, aggiornare o commentare un ticket,
 * registrare una decisione — e li mette davanti a chi possiede la casella.
 *
 * Ha la FORMA della domanda della fase 1 e del pulse (`question`, `options`,
 * `recommendedIndex`, `allowFreeText`) per la stessa ragione: pannello web,
 * blocchi Slack e schemi condivisi funzionano senza una riga in più.
 * `allowFreeText` è SEMPRE `false` — si conferma una proposta, non si scrive.
 *
 * ⚠️ Il pubblico è UNO SOLO: il proprietario della casella (audience
 * `mailbox_owner`, vedi `./routing.ts`). Nemmeno gli admin la vedono, e non è
 * un'ottimizzazione ma l'invariante di privacy della fase: quello che nasce da
 * una casella resta di chi l'ha collegata.
 *
 * ⚠️ `from` e `subject` sono TESTO NON FIDATO — li scrive chi ha mandato la
 * email, cioè spesso un estraneo. Entrano nella frase della notifica e per
 * Slack passano da {@link escapeSlackMrkdwn} (vedi
 * {@link UNTRUSTED_SLACK_PARAMS}).
 */
export interface GoogleProposalEvent {
  kind: "google.proposal";
  /**
   * Identifica QUESTA proposta: è la chiave con cui si ritrovano tutte le copie
   * della notifica quando qualcuno la conferma (stesso ruolo di `pulseId`).
   * Nessun job dietro, quindi è l'unica ancora per la propagazione.
   */
  proposalId: string;
  /** Da dove nasce: una email in perimetro o un evento di calendario. */
  source: "email" | "calendar";
  /** Thread Gmail o evento del calendario: è dove porta "Apri". */
  messageUrl: string;
  /**
   * Id del progetto risolto. OPZIONALE per RETRO-COMPATIBILITÀ: gli eventi
   * scritti prima della fase 6b (fan-out per progetto) non ce l'hanno —
   * `format.ts` deve continuare a parsare/formattare quelle card storiche
   * senza errori. Un evento nuovo lo porta SEMPRE, insieme a `projectName`:
   * nasce dalla riga figlia (`email_proposals`), dove il progetto è certo.
   */
  projectId?: string;
  /** Progetto risolto dalle regole di routing. Assente = ancora da scegliere
   * (solo per le card storiche: un evento nuovo lo porta sempre). */
  projectName?: string;
  /**
   * App M3, Fase D: `calendar_events.id`, **solo per `source: "calendar"`**.
   * È l'ancora con cui un client apre QUELL'appuntamento invece della sola
   * card d'inbox — vedi {@link deepLinkFor} in `push/payload.ts`.
   *
   * Opzionale, e non per pigrizia: le card pubblicate prima di questa fase
   * non ce l'hanno, e il degrado è quello giusto (si apre la giornata, che
   * `receivedAt` porta già). NON è `proposalId` riusato: quello è la chiave
   * di claim di `propagateHandled` e deve restare unico PER PUBBLICAZIONE —
   * vedi il docblock di `inboxGoogleSchema.calendarEventId` in
   * `@stubwise/shared`, che spiega cosa si romperebbe.
   */
  calendarEventId?: string;
  /** Il segnale riconosciuto nel messaggio. */
  signal: "decision" | "request" | "deadline" | "blocker" | "none";
  /** Mittente (email) o organizzatore dell'evento. NON FIDATO. */
  from: string;
  /** Oggetto della email o titolo dell'evento. NON FIDATO. */
  subject: string;
  /**
   * Quando la email è arrivata (o quando l'appuntamento comincia), in ISO
   * 8601. OPZIONALE: gli eventi scritti prima del Task 10 non ce l'hanno, e la
   * card li mostra senza data invece di non mostrarli.
   */
  receivedAt?: string;
  question: string;
  /** Una opzione per proposta, più l'ultima che archivia senza fare nulla. */
  options: AgentQuestionOption[];
  /**
   * Le AZIONI dietro le opzioni, ALLINEATE 1:1: `actions[i]` è ciò che succede
   * scegliendo `options[i]`.
   *
   * ⚠️ **L'allineamento è l'invariante di questo evento**, la stessa di
   * `proposals[i] ↔ options[i]` nel pulse e con lo stesso modo di rompersi:
   * un disallineamento non darebbe nessun errore, farebbe ESEGUIRE l'azione
   * sbagliata su una conferma data in buona fede. Nasce allineato in
   * `buildProposalEvent` (worker) e chi lo rilegge da un jsonb scritto mesi fa
   * — la card d'inbox, il servizio che esegue — DEVE confrontare le lunghezze
   * e degradare invece di accostare l'i-esima azione all'i-esima opzione.
   */
  actions: GoogleProposalAction[];
  recommendedIndex?: number;
  /** Sempre `false`: da una proposta si conferma, non si scrive. */
  allowFreeText: false;
  /**
   * Fase 7b: `true` quando questa proposta viene da una serie configurata
   * con `auto: true` — l'azione è GIÀ ESEGUITA, la card lo dice invece di
   * chiedere. OPZIONALE: assente su ogni evento scritto prima di questo
   * campo (equivale a `false`), come `projectId`/`receivedAt` qui sopra.
   */
  auto?: boolean;
}

/**
 * PROPOSTA PASSATA AL PROGETTO (fase permessi, 22 ott 2026): il proprietario
 * della casella, senza il permesso di confermarla, ha scelto «Passa al
 * progetto» su una sua `google.proposal`. Questa è la card NUOVA per chi nel
 * progetto può decidere (audience `project_deciders`, vedi `./routing.ts`).
 *
 * ⚠️ NON è la card del proprietario allargata: quella resta `mailbox_owner`
 * (nessun admin, mai). Questa è una card a sé, con un'audience di progetto,
 * ed è l'effetto VOLUTO del gesto — il contenuto della mail arriva ai
 * decisori di quel progetto perché il proprietario ha scelto di passarla.
 * Mai al webhook d'istanza (`shouldSendWebhook`): un canale condiviso
 * leggerebbe `from`/`subject` di una casella privata.
 *
 * Stessa FORMA di {@link GoogleProposalEvent} (domanda, opzioni, azioni
 * allineate 1:1) così pannelli, blocchi Slack e servizio d'esecuzione la
 * trattano con lo stesso codice. Le opzioni sono quelle del proprietario
 * MENO `reassign_project` e `hand_to_project`: chi decide nel progetto
 * conferma o scarta, non sposta né ripassa.
 */
export interface GoogleProposalHandedEvent {
  kind: "google.proposal_handed";
  /**
   * `email_proposals.id`, SEMPRE (lo scrive il server al passaggio, dalla riga
   * che ha appena ritrovato): è l'ancora con cui il servizio ritrova la riga
   * da chiudere e con cui il claim chiude tutte le copie dei decisori.
   */
  proposalId: string;
  /** Sempre `"email"`: il calendario non si passa (vedi il servizio). */
  source: "email";
  projectId: string;
  projectName: string;
  /** La pagina del progetto: il thread Gmail è nella casella di un altro. */
  projectUrl: string;
  /** Chi l'ha passata (email del proprietario): vero solo al momento del passaggio. */
  handedBy: string;
  signal: GoogleProposalEvent["signal"];
  /** NON FIDATO, come nella proposta d'origine. */
  from: string;
  /** NON FIDATO, come nella proposta d'origine. */
  subject: string;
  receivedAt?: string;
  question: string;
  options: AgentQuestionOption[];
  /** Allineate 1:1 con `options`, come in {@link GoogleProposalEvent}. */
  actions: GoogleProposalAction[];
  /**
   * Per ogni opzione di QUESTA card, il suo indice sulla card del
   * proprietario: l'esito scritto alla conferma (`outcome.chosenIndices`) è
   * letto dalla card del proprietario con le SUE opzioni, quindi va scritto
   * coi suoi indici. È un fatto del momento del passaggio (le due liste sono
   * immutabili), non un dato derivabile dopo.
   */
  sourceOptionIndices: number[];
  recommendedIndex?: number;
  allowFreeText: false;
  /**
   * Rimandi, lotto 4 (§2): la card di una proposta CONDIVISA passata, per chi
   * la decide nel progetto. Chi decide non vede l'origine (il prototipo,
   * `originFor`) e chi l'ha passata si maschera a lettura: `from`, `subject`
   * e `handedBy` sono vuoti, e il testo non li nomina.
   */
  shared?: true;
}

/**
 * Il fatto di sicurezza di cui l'avviso informa l'interessato (secondo
 * fattore, 23 ott 2026). Ognuno ha la sua frase (`notify.securityAlert.*`).
 */
export type SecurityAlertSubject =
  | "second_factor_reset"
  | "password_reset_link"
  | "passkey_added"
  | "backup_codes_regenerated"
  | "locked"
  | "vault_key_created"
  | "vault_recovery_used"
  | "vault_recovery_key_rotated"
  // Area 9, F1: l'email di login è cambiata (docs/invariants/identity.md).
  | "email_changed"
  // Review di F1 (I2): un'identità esterna collegata da un altro.
  | "slack_linked"
  | "bitbucket_linked"
  // Lotto 10: un Mac associato alla cassaforte, o tolto (dal browser, da un admin).
  | "vault_device_sealed"
  | "vault_device_seal_revoked"
  // Indurimento (I7): una passkey in più apre la cassaforte, o il suo sigillo è cambiato.
  | "vault_seal_added"
  | "vault_seal_replaced"
  // Indurimento (C2): una raffica di letture della cassaforte della stessa persona.
  | "vault_reveal_burst"
  // «Accedi con Stubwise» (fetta 6, D7): un'app esterna collegata (primo
  // consenso), e un refresh riusato (la famiglia di token è stata revocata).
  | "oauth_app_connected"
  | "oauth_refresh_reuse";

/**
 * AVVISO DI SICUREZZA all'interessato (secondo fattore, 23 ott 2026): sul suo
 * account è successo qualcosa che deve sapere anche se non l'ha fatto lui.
 *
 * Destinatario UNO SOLO (audience `account_owner`, `./routing.ts`), mai gli
 * admin per ruolo, mai il webhook d'istanza (`shouldSendWebhook`). Ignora le
 * preferenze di DM e push (`MANDATORY_KINDS` in `./publish.ts`): un avviso che
 * si può spegnere non avvisa chi ha spento tutto proprio prima di subire un
 * azzeramento.
 *
 * Nessun progetto, nessun ticket, nessun link: la card si legge e basta. Mai
 * segreti nel payload — solo il soggetto e l'email di chi ha agito.
 */
export interface SecurityAlertEvent {
  kind: "security.alert";
  subject: SecurityAlertSubject;
  /**
   * Chi ha agito (es. l'admin che ha azzerato il 2FA), come email: vera solo
   * al momento dell'azione, quindi va nell'evento. `null` = nessun attore da
   * nominare (il blocco per tentativi, o l'interessato stesso).
   */
  actorEmail: string | null;
}

/**
 * Integrazione area 2 (9 nov 2026): una persona chiede a un'altra di decidere
 * su una task. Destinatario: la persona a cui si chiede (audience
 * `decision_target`, risolta da `decision_requests.asked_of_user_id`).
 *
 * Nell'evento solo ciò che è vero al momento della pubblicazione (la domanda,
 * il riferimento `CODICE-n` di allora); titolo e codice correnti, se una card
 * li mostra, si leggono dal DB. Nessun link: «Apri» lo DERIVA a lettura
 * (`openUrl`, pagina del ticket nel web) come per `security.alert`.
 */
export interface DecisionRequestedEvent {
  kind: "decision.requested";
  ticketId: string;
  ticketNumber: number;
  projectId: string;
  projectCode: string;
  decisionId: string;
  question: string;
  askedByUserId: string | null;
}

/** La decisione chiesta ha una risposta: la riceve chi l'aveva chiesta (`decision_asker`). */
export interface DecisionAnsweredEvent {
  kind: "decision.answered";
  ticketId: string;
  ticketNumber: number;
  projectId: string;
  projectCode: string;
  decisionId: string;
  question: string;
  /** L'opzione scelta o il testo di «Altro…», com'era al momento della risposta. */
  answerSummary: string;
  answeredByUserId: string | null;
}

/** Cosa è cambiato su una task seguita. */
export type TicketActivityChange = "status" | "assignee" | "comment" | "decision" | "run_cancelled" | "task_deleted";

/**
 * Un cambiamento UMANO su una task (stato, assegnatario, commento): lo
 * ricevono i follower della task tranne chi l'ha fatto (audience
 * `ticket_followers`). Mai dagli scrittori di sistema (pipeline, webhook,
 * triage, intake): hanno già le loro notifiche.
 *
 * `summary` è un DATO, non prosa: il nome del nuovo stato, il nome del nuovo
 * assegnatario — la frase intorno la mette il template della lingua di chi
 * legge. Per un COMMENTO `summary` è vuoto e l'evento porta solo
 * `commentId`: il testo non entra MAI nel jsonb (invariante «un commento
 * eliminato non ha più testo, in nessun posto»). L'inbox ne deriva l'estratto
 * a lettura (`commentText`/`commentDeleted`, mai salvati); push e Slack
 * dicono solo «New comment on <ref>».
 */
export interface TicketActivityEvent {
  kind: "ticket.activity";
  ticketId: string;
  ticketNumber: number;
  projectId: string;
  projectCode: string;
  change: TicketActivityChange;
  summary: string;
  actorUserId: string | null;
  /** Solo `change: "comment"`: il commento, mai il suo testo. */
  commentId?: string;
  /** DERIVATO a lettura dall'inbox: l'inizio del commento. Mai nel jsonb. */
  commentText?: string;
  /** DERIVATO a lettura dall'inbox: il commento è stato eliminato. Mai nel jsonb. */
  commentDeleted?: boolean;
}

/**
 * Integrazione area 2, fetta 2: un'altra persona ha cambiato la pianificazione
 * di una task che era tua — spostata di settimana, tolta dal piano o data a
 * un altro (audience `task_people`: la persona che l'aveva, mai l'attore).
 * Settimane `YYYY-Www` e persone come DATI veri alla pubblicazione;
 * `toAssigneeName` è il nome di allora, come il `summary` di `ticket.activity`.
 */
export interface PlanningChangedEvent {
  kind: "planning.changed";
  ticketId: string;
  ticketNumber: number;
  projectId: string;
  projectCode: string;
  /** La settimana EFFETTIVA prima del cambio (slittamento compreso). */
  fromWeek: string | null;
  toWeek: string | null;
  fromAssigneeId: string | null;
  toAssigneeId: string | null;
  toAssigneeName: string | null;
  actorUserId: string | null;
}

/**
 * Area 10, F5 (D-11 = b): una persona è entrata in un progetto. Nel jsonb i
 * nomi di ALLORA (per le frasi fuori dall'app) e l'id della voce del registro
 * della stessa transazione (`changeLogEntryId`, vero solo adesso); «Undone by»
 * NON sta qui: lo deriva l'inbox a lettura. Con Claude l'attore è la persona
 * per conto di cui agisce (`viaClaude`).
 */
export interface MemberAddedEvent {
  kind: "member.added";
  projectId: string;
  projectCode: string;
  projectName: string;
  addedUserId: string;
  addedName: string;
  roleName: string;
  /** Il ruolo dato: l'inbox ne legge il nome di ADESSO (null se non c'è più). Assente nelle card scritte prima. */
  roleId?: string;
  actorUserId: string | null;
  actorName: string | null;
  viaClaude: boolean;
  changeLogEntryId: string | null;
  /**
   * Workspace (0239, lotto 3): l'ingresso in una WORKSPACE, una card sola per
   * tutti i suoi progetti (D13). `projectId` è il primo progetto aperto della
   * workspace (l'avviso del catalogo vive in un progetto), `projectCode` /
   * `projectName` portano il nome della workspace (le frasi fuori dall'app);
   * i progetti e il nome di adesso li deriva l'inbox a lettura.
   */
  workspaceId?: string;
  workspaceName?: string;
}

/**
 * Area 11, F2 (N-1 = a): una menzione in un commento della doc di prodotto,
 * al menzionato (motivo obbligatorio `mentioned`), mai all'autore. Nel jsonb
 * solo id e codici e il nome di chi ha scritto, di ALLORA, per le frasi fuori
 * dall'app: MAI testo della pagina né del commento. Titolo, codice di adesso,
 * chi ha menzionato (R-G5) e `objectGone` li DERIVA l'inbox a lettura.
 */
export interface ProductDocMentionEvent {
  kind: "product_doc.mention";
  pageId: string;
  pageCode: string;
  projectId: string;
  projectCode: string;
  commentId: string;
  authorUserId: string | null;
  authorName: string;
}

/** Area 11 (F5 lo produce): Claude ha aggiornato una pagina di prodotto. Solo id e codici. */
export interface ProductDocUpdatedEvent {
  kind: "product_doc.updated";
  pageId: string;
  pageCode: string;
  projectId: string;
  projectCode: string;
  revisionId: string | null;
  /**
   * La card arriva dopo un'attesa della coda (budget o pausa). Vero SOLO alla
   * pubblicazione (la sosta del lavoro si azzera quando finisce): per questo
   * sta nell'evento. Assente nelle card di prima = nessuna attesa.
   */
  waited?: "budget" | "paused" | null;
}

/** Area 11 (F5 lo produce): Claude chiede qualcosa su una pagina di prodotto. Solo id e codici. */
export interface ProductDocQuestionEvent {
  kind: "product_doc.question";
  pageId: string;
  pageCode: string;
  projectId: string;
  projectCode: string;
  questionId: string | null;
}

export type ProductDocEvent = ProductDocMentionEvent | ProductDocUpdatedEvent | ProductDocQuestionEvent;

export const isProductDocEvent = (event: NotificationEvent): event is ProductDocEvent =>
  event.kind === "product_doc.mention" || event.kind === "product_doc.updated" || event.kind === "product_doc.question";

/**
 * Chiusure automatiche (design §5): una task o una richiesta chiusa DA SOLA
 * perché una fonte dice che è fatta (oggi solo una mail del thread: un
 * rilascio propone, non chiude). Nel jsonb codice e titolo di ALLORA (per le
 * frasi fuori dall'app) e gli id; nessuna decisione sulla card: «Riapri» sta
 * sulla voce e nel blocco della Home. Mai testo della mail né del modello.
 */
export interface ClosureAppliedEvent {
  kind: "closure.applied";
  closureId: string;
  projectId: string;
  projectCode: string;
  targetKind: "task" | "request";
  targetId: string;
  /** `MEE-12` o `MEE-R3`. */
  targetCode: string;
  targetTitle: string;
  source: "email" | "release";
  /** Il codice del rilascio, per una fonte `release`; null per la posta. */
  releaseCode: string | null;
}

/** Una task ricevuta da un'altra persona (audience `task_people`, mai l'attore). */
export interface TaskAssignedEvent {
  kind: "task.assigned";
  ticketId: string;
  ticketNumber: number;
  projectId: string;
  projectCode: string;
  actorUserId: string | null;
}

/**
 * Area 4, Chat (fetta 1): una menzione diretta `@Nome` in un canale che chi la
 * riceve legge (audience: solo lui, la decide la scrittura). Nel jsonb solo
 * gli id e i nomi di ALLORA per le frasi fuori dall'app (push): l'inbox
 * DERIVA canale, estratto, link e `objectGone` a lettura.
 */
export interface ChatMentionEvent {
  kind: "chat.mention";
  chatMessageId: string;
  channelId: string;
  channelName: string;
  projectId: string | null;
  authorUserId: string | null;
  authorName: string;
}

/**
 * Area 4, Chat (fetta 2): il messaggio chiede una risposta a un MEMBRO del
 * canale (`asks_reply_of`); chi legge senza esserne membro riceve una
 * `chat.mention`. Stessa forma, stessa derivazione a lettura.
 */
export interface ChatQuestionEvent extends Omit<ChatMentionEvent, "kind"> {
  kind: "chat.question";
}

/**
 * Area 7, fetta 1 (0169): le card delle Automations, una persona per
 * pubblicazione (`account_owner`): chi decide un'approvazione, il
 * proprietario di un'esecuzione fallita o di un'automazione messa in pausa
 * da sola (D5), i destinatari di un passo `notify`. Stato, approvatori,
 * anteprima e link si DERIVANO dall'esecuzione a lettura; nell'evento restano
 * gli id e i nomi del momento. `message` (solo `automation.notify`) è il testo
 * del passo: lo scrive chi ha costruito il flusso, quindi NON fidato.
 */
export interface AutomationNotificationEvent {
  kind: "automation.approval" | "automation.failed" | "automation.notify" | "automation.paused";
  /** Null per un'automazione generale (area 7, F4): la card non è di un progetto. */
  projectId: string | null;
  automationId: string;
  automationCode: string;
  automationName: string;
  runId: string | null;
  runNumber: number | null;
  message?: string;
  /** Solo `automation.approval`: il passo che aspettava alla pubblicazione (si decide su quello). */
  path?: string;
}

/**
 * Fetta 3 di «API pubbliche» (0261): un webhook di una chiave API spento DA
 * SOLO dopo 24 ore di errori, a chi l'ha configurato (`account_owner`). Nel
 * jsonb i nomi di ALLORA e l'host, MAI l'URL intero (può portare un token nel
 * percorso o nella query).
 */
export interface ApiKeyWebhookDisabledEvent {
  kind: "api_key.webhook_disabled";
  keyId: string;
  keyName: string;
  webhookId: string;
  webhookName: string;
  host: string;
  reason: "failures";
}

/** Unione tipata di tutti gli eventi che generano una notifica. */
export type NotificationEvent =
  | TicketCreatedEvent
  | PrOpenedEvent
  | PrClosedEvent
  | JobHeldEvent
  | JobPlanReviewEvent
  | JobBudgetHeldEvent
  | ReviewCompletedEvent
  | JobFailedEvent
  | DocsLimitPausedEvent
  | DocsNightlyAttentionEvent
  | RequestCreatedEvent
  | MonitorAlertEvent
  | ReleaseFailedEvent
  | CatalogAlertEvent
  | MonitorRecoveredEvent
  | JobAwaitingInputEvent
  | ProjectPulseEvent
  | ProjectBriefEvent
  | GoogleProposalEvent
  | GoogleProposalHandedEvent
  | SecurityAlertEvent
  | DecisionRequestedEvent
  | DecisionAnsweredEvent
  | TicketActivityEvent
  | PlanningChangedEvent
  | TaskAssignedEvent
  | ChatMentionEvent
  | ChatQuestionEvent
  | MemberAddedEvent
  | ProductDocEvent
  | ClosureAppliedEvent
  | AutomationNotificationEvent
  | ApiKeyWebhookDisabledEvent;

/**
 * Eventi SENZA ticket (`docs.limit_paused`, `monitor.*`, `project.pulse`,
 * `project.brief`, `google.proposal`): non
 * hanno `ticketNumber`/`ticketTitle`/`ticketUrl`, portano una superficie
 * propria.
 */
type NonTicketedEvent =
  | DocsLimitPausedEvent
  | DocsNightlyAttentionEvent
  | RequestCreatedEvent
  | MonitorAlertEvent
  | ReleaseFailedEvent
  | CatalogAlertEvent
  | MonitorRecoveredEvent
  | ProjectPulseEvent
  | ProjectBriefEvent
  | GoogleProposalEvent
  | GoogleProposalHandedEvent
  | SecurityAlertEvent
  | DecisionRequestedEvent
  | DecisionAnsweredEvent
  | TicketActivityEvent
  | PlanningChangedEvent
  | TaskAssignedEvent
  | ChatMentionEvent
  | ChatQuestionEvent
  | MemberAddedEvent
  | ProductDocEvent
  | ClosureAppliedEvent
  | AutomationNotificationEvent
  | ApiKeyWebhookDisabledEvent;

/**
 * Eventi ANCORATI A UN TICKET: hanno `ticketNumber`/`ticketTitle`/`ticketUrl`.
 * Il narrowing per-kind dei punti comuni (ref `#n`, base del payload generico)
 * passa da {@link hasTicket}.
 */
type TicketedEvent = Exclude<NotificationEvent, NonTicketedEvent>;

/** Type guard: l'evento è ancorato a un ticket (ha `ticketNumber` & co.). */
function hasTicket(event: NotificationEvent): event is TicketedEvent {
  return (
    event.kind !== "docs.limit_paused" &&
    event.kind !== "docs.nightly_attention" &&
    event.kind !== "request.created" &&
    event.kind !== "monitor.alert" &&
    event.kind !== "monitor.recovered" &&
    event.kind !== "release.failed" &&
    event.kind !== "release.merged" &&
    event.kind !== "release.succeeded" &&
    event.kind !== "pr.opened" &&
    event.kind !== "pr.analysis_issues" &&
    event.kind !== "pr.corrected" &&
    event.kind !== "docs.release_note" &&
    event.kind !== "support.request" &&
    event.kind !== "server.diagnosis_ready" &&
    event.kind !== "project.pulse" &&
    event.kind !== "project.brief" &&
    event.kind !== "google.proposal" &&
    event.kind !== "google.proposal_handed" &&
    event.kind !== "security.alert" &&
    event.kind !== "decision.requested" &&
    event.kind !== "decision.answered" &&
    event.kind !== "ticket.activity" &&
    event.kind !== "planning.changed" &&
    event.kind !== "task.assigned" &&
    event.kind !== "member.added" &&
    event.kind !== "closure.applied" &&
    event.kind !== "product_doc.mention" &&
    event.kind !== "product_doc.updated" &&
    event.kind !== "product_doc.question" &&
    event.kind !== "chat.mention" &&
    event.kind !== "chat.question" &&
    event.kind !== "automation.approval" &&
    event.kind !== "automation.failed" &&
    event.kind !== "automation.notify" &&
    event.kind !== "automation.paused" &&
    event.kind !== "api_key.webhook_disabled"
  );
}

/** Chiave catalogo dell'etichetta condizione per il monitoraggio. */
const MONITOR_CONDITION_KEY: Record<MonitorCondition, string> = {
  offline: "notify.monitorCondition.offline",
  cpu: "notify.monitorCondition.cpu",
  mem: "notify.monitorCondition.mem",
  disk: "notify.monitorCondition.disk",
  check_down: "notify.monitorCondition.checkDown",
};

/** Tipo dei `kind` degli eventi, per mappare evento → toggle. */
export type NotificationKind = NotificationEvent["kind"];

/**
 * Body posto al webhook per il formato dato: il `contentType` dell'header e il
 * `body` (oggetto serializzato come JSON). È esattamente ciò che riceve il
 * webhook configurato, così l'anteprima web e la documentazione combaciano col
 * dispatch reale.
 */
export interface FormattedNotification {
  contentType: string;
  body: unknown;
}

// --- Formattazione ---
//
// I TESTI delle frasi vivono in `@stubwise/i18n` (chiavi `notify.*`), una sola
// chiave per evento valida per tutti i formati. Ciò che differisce tra Slack /
// Discord / generic — l'emoji, il rendering del riferimento al ticket (`#42`) e
// dei link — è MARKUP, non testo, e resta gestito qui per formato:
//   - `{ref}`  → `*#42*` (Slack) · `**#42**` (Discord) · `#42` (generic)
//   - `{link}` → `<url|label>` (Slack) · `[label](url)` (Discord) · "" (generic)
//   - `{cost}` → suffisso costo localizzato (`notify.costSuffix`) o vuoto
//   - emoji    → anteposta per Slack/Discord, assente nel payload generico

/** Emoji prefisso (Slack/Discord) per ciascun evento. */
const EMOJI: Record<NotificationKind, string> = {
  "ticket.created": "🐛",
  "job.pr_opened": "✅",
  "job.pr_closed": "🔁",
  "job.held": "⏸️",
  "job.plan_review": "📝",
  "job.budget_held": "💸",
  "review.completed": "🔎",
  "job.failed": "❌",
  "docs.limit_paused": "⏸️",
  "docs.nightly_attention": "🌙",
  "request.created": "🙋",
  "monitor.alert": "🔴",
  "release.failed": "🚨",
  "release.merged": "📦",
  "release.succeeded": "✅",
  "pr.opened": "🆕",
  "pr.analysis_issues": "🔎",
  "pr.corrected": "🛠️",
  "docs.release_note": "📝",
  "support.request": "🙋",
  "server.diagnosis_ready": "🩺",
  "monitor.recovered": "🟢",
  "job.awaiting_input": "❓",
  "project.pulse": "📣",
  "project.brief": "🗞️",
  "google.proposal": "📬",
  "google.proposal_handed": "📨",
  "security.alert": "🔐",
  "member.added": "👋",
  "closure.applied": "✅",
  "product_doc.mention": "💬",
  "product_doc.updated": "📝",
  "product_doc.question": "❓",
  "decision.requested": "🤔",
  "decision.answered": "💬",
  "ticket.activity": "👀",
  "planning.changed": "🗓️",
  "task.assigned": "📌",
  "chat.mention": "💬",
  "chat.question": "❓",
  "automation.approval": "✋",
  "automation.failed": "⚠️",
  "api_key.webhook_disabled": "🔌",
  "automation.notify": "🔔",
  "automation.paused": "⏸️",
};

/**
 * Escape mrkdwn del testo NON FIDATO che finisce in un messaggio Slack: Slack
 * vuole `&`, `<` e `>` come entità HTML, ed è anche ciò che impedisce a un
 * testo scritto da altri di iniettare un link (`<https://…|Fidati>`) o di
 * fingersi un'altra parte del messaggio. `*` e `_` restano: al massimo sballano
 * il corsivo, non fingono nulla.
 *
 * Vive QUI, insieme al resto della conoscenza del markup Slack ({@link
 * renderLink}), e lo riusa `./slack-blocks.ts` per le etichette dei bottoni
 * della domanda: una sola definizione, applicata UNA SOLA VOLTA per ogni pezzo
 * di testo (il testo della notifica lo escapa {@link formatNotification}, i
 * blocchi lo inseriscono verbatim).
 */
/**
 * Riassunto "in breve" di un evento, letto in modo DIFENSIVO dal payload jsonb.
 *
 * Serve a chi consegna (il poller delle notifiche) e non può fidarsi della
 * forma della riga: un evento salvato da una versione precedente non ha il
 * campo, e una riga corrotta potrebbe averne uno non stringa. In entrambi i
 * casi `undefined`, e la consegna prosegue senza il blocco del riassunto.
 */
export function eventSummary(rawEvent: Record<string, unknown>): string | undefined {
  const value = rawEvent.summary;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function escapeSlackMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Rende un link nel markup del formato (mai chiamato per `generic`). */
function renderLink(
  format: "slack" | "discord",
  url: string,
  label: string,
): string {
  return format === "slack" ? `<${url}|${label}>` : `[${label}](${url})`;
}

/** Suffisso costo localizzato, o stringa vuota se assente. */
function costParam(
  lang: Language,
  costUsd: number | null | undefined,
): string {
  return costUsd != null ? t(lang, "notify.costSuffix", { cost: costUsd }) : "";
}

/** Riferimento al ticket (`#42`) nel markup del formato. */
function refParam(format: NotificationFormat, ticketNumber: number): string {
  const ref = `#${ticketNumber}`;
  switch (format) {
    case "slack":
      return `*${ref}*`;
    case "discord":
      return `**${ref}**`;
    case "generic":
      return ref;
  }
}

/** I link (già renderizzati) che chiudono la frase, per evento e formato. */
function linkParam(
  format: "slack" | "discord",
  lang: Language,
  event: NotificationEvent,
): string {
  switch (event.kind) {
    case "ticket.created":
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkOpen"));
    case "job.pr_opened":
    case "job.pr_closed":
    case "review.completed":
      return (
        `${renderLink(format, event.prUrl, t(lang, "notify.linkPr"))} · ` +
        `${renderLink(format, event.ticketUrl, t(lang, "notify.linkTicket"))}`
      );
    case "job.held":
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkOpen"));
    case "job.plan_review":
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkReview"));
    case "job.budget_held":
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkOpen"));
    case "job.failed":
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkOpen"));
    case "job.awaiting_input":
      // Si risponde dalla pagina del ticket (o dalla card d'inbox): il link
      // porta lì, come per gli altri eventi che chiedono un intervento umano.
      return renderLink(format, event.ticketUrl, t(lang, "notify.linkOpen"));
    case "docs.limit_paused":
    case "docs.nightly_attention":
      // Nessun ticket: il link porta alla pagina Docs del repository.
      return renderLink(format, event.docsUrl, t(lang, "notify.linkDocs"));
    case "request.created":
      // Il ticket o la voce di backlog: è lì che il maintainer la valuta.
      return renderLink(format, event.url, t(lang, "notify.linkOpen"));
    case "monitor.alert":
    case "monitor.recovered":
      // Nessun ticket: il link porta alla pagina del server nella SPA.
      return renderLink(format, event.url, t(lang, "notify.linkServer"));
    case "release.failed":
    case "release.merged":
    case "release.succeeded":
    case "pr.opened":
    case "pr.analysis_issues":
    case "pr.corrected":
    case "docs.release_note":
    case "support.request":
    case "server.diagnosis_ready":
      // Nessun ticket: il link porta alla pagina del rilascio, della PR, della nota o della conversazione.
      return renderLink(format, event.url, t(lang, "notify.linkOpen"));
    case "project.pulse":
      // Nessun ticket: il link porta al backlog del progetto, che è dove si
      // guardano le proposte per intero (la notifica ne porta solo le prime).
      return renderLink(format, event.projectUrl, t(lang, "notify.linkBacklog"));
    case "project.brief":
      // Nessun ticket: il link porta alla roadmap del progetto, dove il brief
      // si legge per intero in mezzo agli eventi del periodo.
      return renderLink(format, event.projectUrl, t(lang, "notify.linkRoadmap"));
    case "google.proposal":
      // Nessun ticket: il link porta ALLA FONTE — il thread Gmail o l'evento
      // di calendario — perché è lì che si capisce se la proposta ha senso.
      return renderLink(format, event.messageUrl, t(lang, "notify.linkOpen"));
    case "google.proposal_handed":
      // Il thread Gmail sta nella casella di chi l'ha passata: il link porta
      // al progetto, dove la card si decide.
      return renderLink(format, event.projectUrl, t(lang, "notify.linkOpen"));
    case "security.alert":
      // Nessun link: l'avviso si legge, e le frasi non hanno `{link}`.
      return "";
    case "decision.requested":
    case "decision.answered":
    case "ticket.activity":
    case "planning.changed":
    case "task.assigned":
    case "member.added":
    case "closure.applied":
    case "product_doc.mention":
    case "product_doc.updated":
    case "product_doc.question":
    case "chat.mention":
    case "chat.question":
    case "automation.approval":
    case "automation.failed":
    case "automation.notify":
    case "automation.paused":
    case "api_key.webhook_disabled":
      // Il link si DERIVA a lettura (`openUrl`), e le frasi non hanno `{link}`.
      return "";
  }
}

/** Chiave catalogo `notify.*` per ciascun evento. */
const KEY_FOR_KIND: Record<NotificationKind, string> = {
  "ticket.created": "notify.ticketCreated",
  "job.pr_opened": "notify.prOpened",
  "job.pr_closed": "notify.prClosed",
  "job.held": "notify.jobHeld",
  "job.plan_review": "notify.planReview",
  "job.budget_held": "notify.budgetHeld",
  "review.completed": "notify.reviewCompleted",
  "job.failed": "notify.jobFailed",
  "docs.limit_paused": "notify.docsLimitPaused",
  // Il template vero lo sceglie `templateKey` per `reason`.
  "docs.nightly_attention": "notify.docsNightlyOversized",
  // Il template vero lo sceglie `templateKey` (bug / richiesta / unita).
  "request.created": "notify.requestCreated",
  "monitor.alert": "notify.monitorAlert",
  "release.failed": "notify.releaseFailed",
  "release.merged": "notify.alert.releaseMerged",
  "release.succeeded": "notify.alert.releaseSucceeded",
  "pr.opened": "notify.alert.prOpened",
  "pr.analysis_issues": "notify.alert.prAnalysisIssues",
  "pr.corrected": "notify.alert.prCorrected",
  "docs.release_note": "notify.alert.docsReleaseNote",
  "support.request": "notify.alert.supportRequest",
  "server.diagnosis_ready": "notify.alert.serverDiagnosisReady",
  "monitor.recovered": "notify.monitorRecovered",
  "job.awaiting_input": "notify.awaitingInput",
  "project.pulse": "notify.pulse",
  "member.added": "notify.memberAdded",
  // Chiusure automatiche: la frase della fonte (la posta; un rilascio in `templateKey`).
  "closure.applied": "closure.notify.email",
  "product_doc.mention": "notify.productDocMention",
  "product_doc.updated": "notify.productDocUpdated",
  "product_doc.question": "notify.productDocQuestion",
  "project.brief": "notify.brief",
  "google.proposal": "notify.googleProposal",
  "google.proposal_handed": "notify.googleProposalHanded",
  // Il template vero lo sceglie `templateKey` per `subject`.
  "security.alert": "notify.securityAlert.second_factor_reset",
  "decision.requested": "notify.decisionRequested",
  "decision.answered": "notify.decisionAnswered",
  // Il template vero lo sceglie `templateKey` per `change`.
  "ticket.activity": "notify.ticketActivity.status",
  // Il template vero lo sceglie `templateKey` per cosa è cambiato.
  "planning.changed": "notify.planningChanged.moved",
  "task.assigned": "notify.taskAssigned",
  "chat.mention": "notify.chatMention",
  "chat.question": "notify.chatQuestion",
  "automation.approval": "notify.automationApproval",
  "automation.failed": "notify.automationFailed",
  "api_key.webhook_disabled": "notify.apiKeyWebhookDisabled",
  "automation.notify": "notify.automationNotify",
  "automation.paused": "notify.automationPaused",
};

const TICKET_ACTIVITY_KEY: Record<TicketActivityChange, string> = {
  status: "notify.ticketActivity.status",
  assignee: "notify.ticketActivity.assignee",
  comment: "notify.ticketActivity.comment",
  decision: "notify.ticketActivity.decisionRequested",
  run_cancelled: "notify.ticketActivity.runCancelled",
  task_deleted: "notify.ticketActivity.taskDeleted",
};

/**
 * Chiave della frase dell'avviso di sicurezza, per soggetto e presenza
 * dell'attore: con l'attore la frase lo nomina («… da admin@…»), senza no.
 * Esaustiva su {@link SecurityAlertSubject}: un soggetto nuovo non compila
 * finché non gli si scrive la frase.
 */
const SECURITY_ALERT_KEY: Record<SecurityAlertSubject, { withActor: string; withoutActor: string }> = {
  second_factor_reset: {
    withActor: "notify.securityAlert.second_factor_reset.actor",
    withoutActor: "notify.securityAlert.second_factor_reset",
  },
  password_reset_link: {
    withActor: "notify.securityAlert.password_reset_link.actor",
    withoutActor: "notify.securityAlert.password_reset_link",
  },
  passkey_added: {
    withActor: "notify.securityAlert.passkey_added.actor",
    withoutActor: "notify.securityAlert.passkey_added",
  },
  backup_codes_regenerated: {
    withActor: "notify.securityAlert.backup_codes_regenerated.actor",
    withoutActor: "notify.securityAlert.backup_codes_regenerated",
  },
  locked: {
    withActor: "notify.securityAlert.locked.actor",
    withoutActor: "notify.securityAlert.locked",
  },
  vault_key_created: {
    withActor: "notify.securityAlert.vault_key_created.actor",
    withoutActor: "notify.securityAlert.vault_key_created",
  },
  vault_recovery_used: {
    withActor: "notify.securityAlert.vault_recovery_used.actor",
    withoutActor: "notify.securityAlert.vault_recovery_used",
  },
  vault_recovery_key_rotated: {
    withActor: "notify.securityAlert.vault_recovery_key_rotated.actor",
    withoutActor: "notify.securityAlert.vault_recovery_key_rotated",
  },
  email_changed: {
    withActor: "notify.securityAlert.email_changed.actor",
    withoutActor: "notify.securityAlert.email_changed",
  },
  slack_linked: {
    withActor: "notify.securityAlert.slack_linked.actor",
    withoutActor: "notify.securityAlert.slack_linked",
  },
  bitbucket_linked: {
    withActor: "notify.securityAlert.bitbucket_linked.actor",
    withoutActor: "notify.securityAlert.bitbucket_linked",
  },
  vault_device_sealed: {
    withActor: "notify.securityAlert.vault_device_sealed.actor",
    withoutActor: "notify.securityAlert.vault_device_sealed",
  },
  vault_reveal_burst: {
    withActor: "notify.securityAlert.vault_reveal_burst.actor",
    withoutActor: "notify.securityAlert.vault_reveal_burst",
  },
  // Li fa sempre la persona stessa (o nessuno): una frase sola.
  oauth_app_connected: {
    withActor: "notify.securityAlert.oauth_app_connected",
    withoutActor: "notify.securityAlert.oauth_app_connected",
  },
  oauth_refresh_reuse: {
    withActor: "notify.securityAlert.oauth_refresh_reuse",
    withoutActor: "notify.securityAlert.oauth_refresh_reuse",
  },
  vault_seal_added: {
    withActor: "notify.securityAlert.vault_seal_added.actor",
    withoutActor: "notify.securityAlert.vault_seal_added",
  },
  vault_seal_replaced: {
    withActor: "notify.securityAlert.vault_seal_replaced.actor",
    withoutActor: "notify.securityAlert.vault_seal_replaced",
  },
  vault_device_seal_revoked: {
    withActor: "notify.securityAlert.vault_device_seal_revoked.actor",
    withoutActor: "notify.securityAlert.vault_device_seal_revoked",
  },
};

/**
 * Una `review.completed` che NON è una review completata: dentro una serie di
 * correzioni automatiche la review è fallita (C10b del ciclo di correzione).
 * Il worker la pubblica con `verdict: null` e `cycle.stoppedReason:
 * "review_failed"`; basta uno dei due (un jsonb scritto a mano, o un campo
 * perso) per non chiamarla «completata» né «pronta», e per non inventarle un
 * verdetto. L'UNICA definizione: la usano il testo ({@link templateKey}), il
 * titolo della push e il server (`summaryForItem`, nessun riassunto di una
 * review precedente). Legge un evento che può venire da un jsonb vecchio:
 * tollera `cycle` assente.
 */
export function isReviewFailedEvent(event: NotificationEvent): boolean {
  if (event.kind !== "review.completed") return false;
  return event.verdict === null || event.cycle?.stoppedReason === "review_failed";
}

/**
 * L'esito di una review per la card d'inbox (`InboxItem.reviewOutcome`, F8 del
 * ciclo di correzione): ciò da cui web e app decidono il TONO
 * (`reviewOutcomeNeedsAttention` di `@stubwise/shared`). Derivato a lettura
 * dall'evento persistito, con la STESSA precedenza della frase: prima la
 * review fallita ({@link isReviewFailedEvent}), poi lo stop al tetto
 * (`cycle.stopped`, anche senza `stoppedReason` su un evento vecchio: era
 * l'unico stop che esisteva), poi il verdetto.
 *
 * Legge un jsonb che può essere vecchio o anomalo: senza `cycle` decide il
 * verdetto, e un verdetto che non è nessuno dei due noti dà `null` (la card
 * resta col tono di prima) invece di indovinare.
 */
export function reviewOutcomeOf(event: NotificationEvent): InboxReviewOutcome | null {
  if (event.kind !== "review.completed") return null;
  if (isReviewFailedEvent(event)) return "review_failed";
  if (event.cycle?.stopped === true) return "stopped_at_cap";
  if (event.verdict === "approve") return "approved";
  if (event.verdict === "request_changes") return "changes_requested";
  return null;
}

/**
 * La chiave `notify.*` della frase: quella del kind, tranne per una review
 * fallita dentro una serie ({@link isReviewFailedEvent}), che ha una frase sua
 * (`notify.reviewStopped`) — stesso kind, nessun valore nuovo di
 * `notification_kind`.
 */
/** Un DM non ha nome (`chat_channels.name` vuoto): la frase dice «in un messaggio diretto», non «in #». */
export const isDirectMessageEvent = (event: NotificationEvent): boolean =>
  (event.kind === "chat.mention" || event.kind === "chat.question") && event.channelName === "";

function templateKey(event: NotificationEvent): string {
  // Area 11, F2: chi ha scritto non si nomina (chi legge non lo vede, R-G5: il nome lo deriva l'inbox).
  if (event.kind === "product_doc.mention" && event.authorName === "") return "notify.productDocMention.anonymous";
  if (isDirectMessageEvent(event)) {
    return event.kind === "chat.question" ? "notify.chatQuestion.dm" : "notify.chatMention.dm";
  }
  if (event.kind === "closure.applied" && event.source === "release") return "closure.notify.release";
  if (event.kind === "security.alert") {
    // Un jsonb anomalo (soggetto ignoto) lancia qui: lo prende il recinto di
    // chi rende la card, che degrada al `kind`.
    const keys = SECURITY_ALERT_KEY[event.subject];
    if (!keys) throw new Error(`soggetto di security.alert sconosciuto: ${String(event.subject)}`);
    return typeof event.actorEmail === "string" && event.actorEmail !== "" ? keys.withActor : keys.withoutActor;
  }
  if (event.kind === "google.proposal_handed" && event.shared === true) return "notify.googleProposalHandedShared";
  if (event.kind === "server.diagnosis_ready" && event.outcome !== undefined && event.outcome !== "attributed") {
    return `notify.alert.serverAnalysis.${event.outcome}`;
  }
  if (event.kind === "planning.changed") {
    // La riceve chi l'aveva: «data a un altro» se l'assegnatario è cambiato,
    // altrimenti è ancora sua, spostata o tolta dalla settimana.
    if (event.toAssigneeId !== event.fromAssigneeId) {
      return event.toAssigneeId === null ? "notify.planningChanged.unassigned" : "notify.planningChanged.reassigned";
    }
    return event.toWeek === null ? "notify.planningChanged.unplanned" : "notify.planningChanged.moved";
  }
  if (event.kind === "ticket.activity") {
    if (event.change === "comment") {
      if (event.commentDeleted === true) return "notify.ticketActivity.commentDeleted";
      // Senza l'estratto derivato (push, Slack, una card senza commento): la
      // frase generica, senza testo.
      return typeof event.commentText === "string" && event.commentText !== ""
        ? TICKET_ACTIVITY_KEY.comment
        : "notify.ticketActivity.commentNoText";
    }
    // Una decisione: `summary` dice SOLO cosa è successo (`requested` |
    // `answered`), mai la domanda — come per i commenti.
    if (event.change === "decision") {
      return event.summary === "answered"
        ? "notify.ticketActivity.decisionAnswered"
        : "notify.ticketActivity.decisionRequested";
    }
    // Un `change` ignoto (jsonb anomalo) ricade sulla frase dello stato.
    return TICKET_ACTIVITY_KEY[event.change] ?? TICKET_ACTIVITY_KEY.status;
  }
  if (event.kind === "request.created") {
    if (event.requestKind === "bug") return "notify.requestCreatedBug";
    return event.merged ? "notify.requestCreatedMerged" : "notify.requestCreated";
  }
  if (event.kind === "docs.nightly_attention" && event.reason === "item_failing") {
    return "notify.docsNightlyItemFailing";
  }
  // La frase si DERIVA dal codice della reason a ogni resa (F2b): vale anche
  // per le card già in inbox, il cui jsonb porta una frase storica.
  if (
    event.kind === "docs.limit_paused" &&
    docsPauseReasonOf(event.reason) === BACKGROUND_THRESHOLD_PAUSE_REASON
  ) {
    return "notify.docsThresholdPaused";
  }
  return isReviewFailedEvent(event) ? "notify.reviewStopped" : KEY_FOR_KIND[event.kind];
}

/**
 * Il `{verdict}` di `notify.reviewCompleted`. Fermo al tetto: il verdetto dice
 * PERCHÉ nessuno sta più correggendo. Senza `cycle` (evento vecchio, PR
 * esterna) il testo resta quello di sempre, e uno `stopped` senza
 * `stoppedReason` (evento pubblicato prima del campo) è lo stop al tetto,
 * l'unico che esisteva. La review fallita non passa di qui: ha la sua frase
 * ({@link templateKey}).
 */
function reviewVerdictText(lang: Language, event: ReviewCompletedEvent): string {
  const cycle = event.cycle;
  if (cycle?.stopped) return t(lang, "notify.verdict.stoppedAtCap", { rounds: cycle.round });
  return t(lang, event.verdict === "approve" ? "notify.verdict.approve" : "notify.verdict.requestChanges");
}

/** Params (oltre a ref/link/cost) specifici per evento, passati a `t()`. */
function textParams(
  event: NotificationEvent,
  lang: Language,
): Record<string, string | number> {
  // Eventi senza ticket: parametri propri, niente base ticketTitle.
  if (!hasTicket(event)) {
    // Niente `reason`: sceglie il template (templateKey), non si interpola
    // (resta nel payload generic, come codice, via formatGeneric).
    if (event.kind === "docs.limit_paused") {
      return {
        repositoryName: event.repositoryName,
        projectName: event.projectName,
      };
    }
    // Giro notturno: numeri dall'evento, mai prosa generata. Un evento vecchio
    // o anomalo senza `counts` degrada a zero invece di lanciare.
    if (event.kind === "docs.nightly_attention") {
      return {
        repositoryName: event.repositoryName,
        projectName: event.projectName,
        runs: event.runs ?? 0,
        threshold: event.threshold ?? 0,
        commits: event.counts?.commits ?? 0,
        candidates: event.counts?.candidates ?? 0,
        newAreas: event.counts?.newAreas ?? 0,
        phase: event.phase ?? "",
        key: event.key ?? "",
        lastError: event.lastError ?? "",
      };
    }
    // Chi ha chiesto, dove, cosa: email e titolo sono NON FIDATI, vedi
    // `UNTRUSTED_SLACK_PARAMS`.
    if (event.kind === "request.created") {
      return { email: event.requesterEmail, project: event.projectName, title: event.title };
    }
    // Il pulse nomina il progetto e da quanti giorni è fermo. I TITOLI delle
    // proposte non entrano nella frase: vivono nelle opzioni, che ogni
    // superficie rende a modo suo (bottoni Slack, pannello web).
    if (event.kind === "project.pulse") {
      return { project: event.projectName, idleDays: event.idleDays };
    }
    // Il brief nomina il progetto, il periodo coperto e la sua prima frase.
    if (event.kind === "project.brief") {
      return {
        project: event.projectName,
        periodStart: event.periodStart,
        periodEnd: event.periodEnd,
        headline: event.headline,
      };
    }
    // La proposta nomina mittente e oggetto (o organizzatore e titolo
    // dell'evento): sono l'unica cosa che permette di riconoscere DI QUALE
    // messaggio si parla senza aprirlo. Entrambi NON FIDATI, vedi
    // `UNTRUSTED_SLACK_PARAMS`.
    if (event.kind === "google.proposal") {
      return { from: event.from, subject: event.subject };
    }
    // La proposta passata nomina anche chi l'ha passata e il progetto.
    if (event.kind === "google.proposal_handed") {
      // Una condivisa non nomina né l'origine né chi l'ha passata (lotto 4, §2).
      if (event.shared === true) return { project: event.projectName };
      return { from: event.from, subject: event.subject, handedBy: event.handedBy, project: event.projectName };
    }
    // L'avviso di sicurezza nomina solo chi ha agito (se c'è): la frase la
    // sceglie il soggetto.
    if (event.kind === "security.alert") {
      return { actor: event.actorEmail ?? "" };
    }
    // Decisioni e attività: il riferimento `CODICE-n` dell'evento, più la
    // domanda, la risposta o il dato del cambio (NON FIDATI, vedi
    // `UNTRUSTED_SLACK_PARAMS`).
    if (event.kind === "decision.requested") {
      return { ref: taskRef(event), question: event.question };
    }
    if (event.kind === "decision.answered") {
      return { ref: taskRef(event), question: event.question, answer: event.answerSummary };
    }
    if (event.kind === "planning.changed") {
      return { ref: taskRef(event), week: event.toWeek ?? "", person: event.toAssigneeName ?? "" };
    }
    if (event.kind === "task.assigned") {
      return { ref: taskRef(event) };
    }
    if (event.kind === "member.added") {
      return { person: event.addedName, project: event.projectCode, role: event.roleName };
    }
    if (event.kind === "closure.applied") {
      return { code: event.targetCode, title: event.targetTitle, release: event.releaseCode ?? "" };
    }
    if (event.kind === "product_doc.mention") {
      return { author: event.authorName, code: event.pageCode };
    }
    if (event.kind === "product_doc.updated" || event.kind === "product_doc.question") {
      return { code: event.pageCode };
    }
    if (event.kind === "chat.mention" || event.kind === "chat.question") {
      return { author: event.authorName, channel: event.channelName };
    }
    if (isAutomationEvent(event)) {
      return { automation: event.automationName, code: event.automationCode, message: event.message ?? "" };
    }
    if (event.kind === "api_key.webhook_disabled") {
      // Il nome della chiave, quello del webhook e l'host: MAI l'URL intero.
      return { key: event.keyName, webhook: event.webhookName, host: event.host };
    }
    if (event.kind === "release.failed" || event.kind === "release.merged" || event.kind === "release.succeeded") {
      return { code: event.releaseCode, title: event.title };
    }
    if (event.kind === "pr.opened" || event.kind === "pr.analysis_issues" || event.kind === "pr.corrected") {
      return { repo: event.repositoryName, number: String(event.prNumber), title: event.title };
    }
    if (event.kind === "docs.release_note") {
      return { repo: event.repositoryName, title: event.title };
    }
    if (event.kind === "support.request") {
      return { code: event.requestCode, title: event.title, customer: event.customerName ?? t(lang, "notify.alert.anonymousCustomer") };
    }
    if (event.kind === "server.diagnosis_ready") {
      return { server: event.serverName, code: event.taskCode ?? "", title: event.title };
    }
    if (event.kind === "ticket.activity") {
      return {
        ref: taskRef(event),
        summary: event.change === "comment" ? (event.commentText ?? "") : event.summary,
      };
    }
    // monitor.alert | monitor.recovered: la condizione è resa come etichetta
    // localizzata; il detail è già una frase leggibile.
    return {
      serverName: event.serverName,
      condition: t(lang, MONITOR_CONDITION_KEY[event.condition]),
      detail: event.detail,
    };
  }
  const base: Record<string, string | number> = {
    ticketTitle: event.ticketTitle,
    projectName: event.projectName,
  };
  switch (event.kind) {
    case "ticket.created":
      return { ...base, source: event.source };
    case "job.held":
      return { ...base, type: event.type, effort: event.effort };
    case "job.budget_held":
      return {
        ...base,
        scope: t(
          lang,
          event.scope === "ticket" ? "notify.scopeTicket" : "notify.scopeMonthly",
        ),
        limit: event.limitUsd.toFixed(2),
        spent: event.spentUsd.toFixed(2),
      };
    case "review.completed":
      // `rounds` serve solo a `notify.reviewStopped` (review fallita).
      return { ...base, verdict: reviewVerdictText(lang, event), rounds: event.cycle?.round ?? 0 };
    case "job.failed":
      return { ...base, error: event.error };
    case "job.awaiting_input":
      return { ...base, question: event.question };
    default:
      return base;
  }
}

/**
 * Parametri il cui contenuto NON è nostro e va escapato prima di finire in un
 * messaggio Slack (vedi {@link escapeSlackMrkdwn}). Solo per il formato
 * `slack`: il testo piano dell'inbox web e il payload `generic` devono restare
 * leggibili, e il markdown di Discord non ha questa sintassi.
 *
 * `question` la scrive l'AGENTE (tool `ask_user`): nasce con la pianificazione
 * interattiva ed è chiusa qui.
 *
 * ⚠️ NON è l'elenco completo dei parametri non fidati: `ticketTitle` (lo scrive
 * chi apre il ticket, widget pubblico incluso), `error` (messaggio d'eccezione
 * o output dell'agente) e `detail` (nome del check e ultimo errore riportato
 * dall'agente sull'host monitorato) hanno la stessa origine. È un vettore
 * PRE-ESISTENTE che riguarda quasi tutti i kind e va chiuso a parte, non di
 * straforo insieme a una feature: finché non lo si fa, questa mappa dice quali
 * pezzi sono coperti e quali no.
 *
 * `project.pulse` NON ha una voce, e non è una dimenticanza: i suoi testi non
 * fidati sono i TITOLI delle voci di backlog (li scrivono gli utenti, widget
 * pubblico compreso), ma quei titoli non passano di qui — la frase del pulse
 * nomina solo progetto e giorni di fermo. Su Slack arrivano come etichette
 * delle opzioni, e le escapa `./slack-blocks.ts`. Aggiungerli qui non
 * escaperebbe nulla oggi, e il giorno in cui la frase li includesse produrrebbe
 * un doppio escape (entità `&amp;amp;`) invece di proteggerli meglio.
 */
const UNTRUSTED_SLACK_PARAMS: Partial<Record<NotificationKind, readonly string[]>> = {
  "job.awaiting_input": ["question"],
  // `headline` la scrive l'AI del brief settimanale, su input non fidato
  // (titoli di ticket, messaggi di commit): stessa famiglia di `question`.
  "project.brief": ["headline"],
  // `from` e `subject` li scrive CHI HA MANDATO LA EMAIL — il caso più
  // estraneo di tutti — e stanno dentro la frase: qui l'escape non è una
  // precauzione teorica.
  "google.proposal": ["from", "subject"],
  "google.proposal_handed": ["from", "subject"],
  // L'ultimo errore è testo di un processo esterno (output del CLI/git).
  "docs.nightly_attention": ["lastError", "key"],
  // Il nome di chi scrive e quello del canale li scelgono le persone.
  "chat.mention": ["author", "channel"],
  "chat.question": ["author", "channel"],
  // Area 11, F2: il nome di chi ha scritto il commento lo sceglie una persona.
  "product_doc.mention": ["author"],
  // Chiusure automatiche: il titolo della voce lo scrive una persona, o nasce da una mail.
  "closure.applied": ["title"],
  // Il nome dell'automazione e il testo di `notify` li scrivono le persone.
  "automation.approval": ["automation"],
  "automation.failed": ["automation"],
  // Fetta 3 di «API pubbliche»: i nomi della chiave e del webhook li sceglie una persona.
  "api_key.webhook_disabled": ["key", "webhook"],
  "automation.notify": ["automation", "message"],
  "automation.paused": ["automation"],
  // Il titolo della PR lo scrive chi l'ha aperta (anche fuori da Stubwise).
  "release.failed": ["title"],
  // Email e titolo li scrive il collaboratore (e il titolo, via widget, chiunque).
  "request.created": ["email", "title"],
  // L'email di chi ha agito la scrive un utente al proprio account.
  "security.alert": ["actor"],
  // Domanda e risposta le scrivono le persone; il dato del cambio può essere
  // l'inizio di un commento.
  "decision.requested": ["question"],
  "decision.answered": ["question", "answer"],
  "ticket.activity": ["summary"],
  // Il nome della persona lo sceglie un utente per sé.
  "planning.changed": ["person"],
};

/** `CODICE-n` della task dell'evento, com'era alla pubblicazione. */
function taskRef(event: { projectCode: string; ticketNumber: number }): string {
  return `${event.projectCode}-${event.ticketNumber}`;
}

/**
 * Frase localizzata per un formato con markup (Slack/Discord), inclusi emoji,
 * riferimento `#n` e link. Unica fonte testuale: le chiavi `notify.*`.
 */
function renderText(
  format: "slack" | "discord",
  lang: Language,
  event: NotificationEvent,
): string {
  const cost = event.kind === "job.pr_opened" ? costParam(lang, event.costUsd) : "";
  const params = textParams(event, lang);
  if (format === "slack") {
    for (const name of UNTRUSTED_SLACK_PARAMS[event.kind] ?? []) {
      const value = params[name];
      if (typeof value === "string") params[name] = escapeSlackMrkdwn(value);
    }
  }
  const sentence = t(lang, templateKey(event), {
    ...params,
    // `{ref}` esiste solo per gli eventi ancorati a un ticket.
    ...(hasTicket(event) ? { ref: refParam(format, event.ticketNumber) } : {}),
    cost,
    link: linkParam(format, lang, event),
  });
  return `${EMOJI[event.kind]} ${sentence}`;
}

/** Corpo Slack: `{ text }` in mrkdwn, link in stile `<url|label>`. */
function formatSlack(event: NotificationEvent, lang: Language): Record<string, unknown> {
  return { text: renderText("slack", lang, event) };
}

/** Corpo Discord: `{ content }` in markdown, link in stile `[label](url)`. */
function formatDiscord(event: NotificationEvent, lang: Language): Record<string, unknown> {
  return { content: renderText("discord", lang, event) };
}

/**
 * Frase di riepilogo localizzata, senza markup né link: il testo PIANO
 * dell'evento. È ciò che finisce nel campo `message` del payload generico ed è
 * anche il testo che l'inbox per-utente mostra nella lingua del destinatario
 * (l'URL su cui portare l'utente è un dato a parte, non un link nella frase).
 *
 * Riusa la stessa chiave `notify.*` degli altri formati — unica fonte testuale:
 * `{link}` è vuoto (gli URL sono campi a parte) e `{ref}` è il `#n` nudo; lo
 * spazio finale lasciato da `{link}` vuoto viene rifilato.
 */
export function formatNotificationText(event: NotificationEvent, lang: Language = "en"): string {
  const cost = event.kind === "job.pr_opened" ? costParam(lang, event.costUsd) : "";
  return t(lang, templateKey(event), {
    ...textParams(event, lang),
    ...(hasTicket(event) ? { ref: refParam("generic", event.ticketNumber) } : {}),
    cost,
    link: "",
  }).trim();
}

/** Payload generico machine-readable: campi piatti, niente markup. */
function formatGeneric(event: NotificationEvent, lang: Language): Record<string, unknown> {
  // Eventi senza ticket: base propria (superficie dedicata al posto di
  // ticketNumber/title/ticketUrl). Gli eventi con ticket restano INVARIATI.
  if (!hasTicket(event)) {
    if (event.kind === "docs.limit_paused") {
      return {
        event: event.kind,
        projectName: event.projectName,
        repositoryName: event.repositoryName,
        message: formatNotificationText(event, lang),
        docsUrl: event.docsUrl,
        // Il codice stabile, anche per un evento storico con la frase nel jsonb.
        reason: docsPauseReasonOf(event.reason),
      };
    }
    if (event.kind === "docs.nightly_attention") {
      return {
        event: event.kind,
        reason: event.reason,
        projectName: event.projectName,
        repositoryName: event.repositoryName,
        night: event.night,
        message: formatNotificationText(event, lang),
        docsUrl: event.docsUrl,
        counts: event.counts ?? null,
        runs: event.runs ?? null,
        threshold: event.threshold ?? null,
        phase: event.phase ?? null,
        key: event.key ?? null,
        lastError: event.lastError ?? null,
      };
    }
    if (event.kind === "request.created") {
      return {
        event: event.kind,
        requestKind: event.requestKind,
        projectName: event.projectName,
        title: event.title,
        requesterEmail: event.requesterEmail,
        merged: event.merged,
        ticketNumber: event.ticketNumber ?? null,
        message: formatNotificationText(event, lang),
        url: event.url,
      };
    }
    if (event.kind === "project.pulse") {
      // Payload AUTOSUFFICIENTE: la domanda con le sue opzioni (come per
      // `job.awaiting_input`) più le proposte con l'ancora alla voce di
      // backlog, così chi consuma il webhook sa QUALI voci sono in ballo.
      return {
        event: event.kind,
        pulseId: event.pulseId,
        projectName: event.projectName,
        idleDays: event.idleDays,
        message: formatNotificationText(event, lang),
        projectUrl: event.projectUrl,
        question: event.question,
        options: event.options,
        recommendedIndex: event.recommendedIndex ?? null,
        allowFreeText: event.allowFreeText,
        proposals: event.proposals,
      };
    }
    if (event.kind === "project.brief") {
      // Payload AUTOSUFFICIENTE: chi consuma il webhook sa quale brief è, che
      // periodo copre e come si apre, senza chiamare l'API.
      return {
        event: event.kind,
        briefId: event.briefId,
        projectName: event.projectName,
        periodStart: event.periodStart,
        periodEnd: event.periodEnd,
        headline: event.headline,
        // Il markdown intero quando c'è: un consumatore del webhook (un bot di
        // canale, un digest via email) deve poter pubblicare il brief senza
        // chiamare l'API. Assente — non `null` — quando il brief non ha testo.
        ...(event.summary ? { summary: event.summary } : {}),
        message: formatNotificationText(event, lang),
        projectUrl: event.projectUrl,
      };
    }
    if (event.kind === "google.proposal") {
      // Payload AUTOSUFFICIENTE: chi consuma il webhook sa quale proposta è, da
      // dove nasce e che scelte offre, senza chiamare l'API. Le AZIONI
      // eseguibili non ci sono: si confermano dall'inbox, non dal webhook.
      return {
        event: event.kind,
        proposalId: event.proposalId,
        source: event.source,
        signal: event.signal,
        from: event.from,
        subject: event.subject,
        ...(event.receivedAt ? { receivedAt: event.receivedAt } : {}),
        ...(event.projectId ? { projectId: event.projectId } : {}),
        ...(event.projectName ? { projectName: event.projectName } : {}),
        message: formatNotificationText(event, lang),
        messageUrl: event.messageUrl,
        question: event.question,
        options: event.options,
        recommendedIndex: event.recommendedIndex ?? null,
        allowFreeText: event.allowFreeText,
      };
    }
    if (event.kind === "google.proposal_handed") {
      // Mai consegnato al webhook (`shouldSendWebhook` lo esclude, come la
      // proposta d'origine): il ramo esiste perché il formatter è esaustivo, e
      // non ripete il contenuto della mail oltre la frase.
      return {
        event: event.kind,
        proposalId: event.proposalId,
        projectId: event.projectId,
        projectName: event.projectName,
        message: formatNotificationText(event, lang),
        projectUrl: event.projectUrl,
      };
    }
    if (event.kind === "security.alert") {
      // Mai consegnato al webhook (`shouldSendWebhook` lo esclude): il ramo
      // esiste perché il formatter è esaustivo.
      return {
        event: event.kind,
        subject: event.subject,
        actorEmail: event.actorEmail,
        message: formatNotificationText(event, lang),
      };
    }
    if (event.kind === "api_key.webhook_disabled") {
      // Mai consegnato al webhook (`account_owner`): il ramo c'è per l'esaustività.
      return { event: event.kind, keyId: event.keyId, webhookId: event.webhookId, host: event.host, message: formatNotificationText(event, lang) };
    }
    if (isAutomationEvent(event)) {
      // Mai consegnato al webhook (`account_owner`): il ramo c'è per l'esaustività.
      return {
        event: event.kind,
        automationCode: event.automationCode,
        runId: event.runId,
        message: formatNotificationText(event, lang),
      };
    }
    if (event.kind === "chat.mention" || event.kind === "chat.question") {
      // Mai consegnato al webhook (`account_owner`): il ramo c'è per l'esaustività.
      return {
        event: event.kind,
        channelId: event.channelId,
        chatMessageId: event.chatMessageId,
        message: formatNotificationText(event, lang),
      };
    }
    if (
      event.kind === "decision.requested" ||
      event.kind === "decision.answered" ||
      event.kind === "ticket.activity" ||
      event.kind === "planning.changed" ||
      event.kind === "task.assigned"
    ) {
      // Mai consegnati al webhook (`shouldSendWebhook` li esclude: sono rivolti
      // a persone, non al canale del team): il ramo c'è per l'esaustività.
      return {
        event: event.kind,
        ticketId: event.ticketId,
        ticketNumber: event.ticketNumber,
        projectCode: event.projectCode,
        message: formatNotificationText(event, lang),
      };
    }
    if (event.kind === "release.failed") {
      return {
        event: event.kind,
        projectId: event.projectId,
        releaseCode: event.releaseCode,
        title: event.title,
        failedRun: event.failedRun,
        message: formatNotificationText(event, lang),
        releaseUrl: event.url,
      };
    }
    // Area 8, F2: i tipi del catalogo non vanno mai sul webhook (M3); il ramo
    // c'è per l'esaustività del payload.
    if (
      event.kind === "release.merged" ||
      event.kind === "release.succeeded" ||
      event.kind === "pr.opened" ||
      event.kind === "pr.analysis_issues" ||
      event.kind === "pr.corrected" ||
      event.kind === "docs.release_note" ||
      event.kind === "support.request" ||
      event.kind === "server.diagnosis_ready"
    ) {
      return { event: event.kind, projectId: event.projectId, title: event.title, message: formatNotificationText(event, lang), url: event.url };
    }
    if (isProductDocEvent(event)) {
      // Area 11, F2: un avviso del catalogo, mai sul webhook (M3): il ramo c'è per l'esaustività.
      return { event: event.kind, projectId: event.projectId, pageId: event.pageId, pageCode: event.pageCode, message: formatNotificationText(event, lang) };
    }
    if (event.kind === "closure.applied") {
      // Chiusure automatiche: un avviso del catalogo, mai sul webhook (M3): il ramo c'è per l'esaustività.
      return { event: event.kind, projectId: event.projectId, targetKind: event.targetKind, targetCode: event.targetCode, message: formatNotificationText(event, lang) };
    }
    if (event.kind === "member.added") {
      // Area 10, F5: un webhook lo riceve solo dove l'evento è scelto (E-2).
      return { event: event.kind, projectId: event.projectId, projectCode: event.projectCode, message: formatNotificationText(event, lang) };
    }
    // monitor.alert | monitor.recovered: la `condition` resta l'enum grezzo
    // (machine-readable), il `detail` la descrizione, `serverUrl` la pagina
    // server (uniforme a ticketUrl/docsUrl degli altri eventi).
    return {
      event: event.kind,
      serverName: event.serverName,
      condition: event.condition,
      detail: event.detail,
      message: formatNotificationText(event, lang),
      serverUrl: event.url,
    };
  }
  const base = {
    event: event.kind,
    ticketNumber: event.ticketNumber,
    title: event.ticketTitle,
    projectName: event.projectName,
    message: formatNotificationText(event, lang),
    ticketUrl: event.ticketUrl,
  };
  switch (event.kind) {
    case "ticket.created":
      return { ...base, source: event.source };
    case "job.pr_opened":
      return {
        ...base,
        prUrl: event.prUrl,
        costUsd: event.costUsd ?? null,
        summary: event.summary ?? null,
      };
    case "job.pr_closed":
      return { ...base, prUrl: event.prUrl };
    case "job.held":
      return { ...base, type: event.type, effort: event.effort };
    case "job.plan_review":
      // `summary` SEMPRE presente (null quando manca), come `costUsd` e
      // `recommendedIndex`: chi consuma il webhook non deve distinguere fra
      // "campo assente perché versione vecchia" e "riassunto non generato".
      return { ...base, summary: event.summary ?? null };
    case "job.budget_held":
      return {
        ...base,
        scope: event.scope,
        limitUsd: event.limitUsd,
        spentUsd: event.spentUsd,
      };
    case "review.completed":
      return {
        ...base,
        prUrl: event.prUrl,
        verdict: event.verdict,
        summary: event.summary ?? null,
        // Sempre presente (null quando manca), come `summary`: chi consuma il
        // webhook non deve distinguere "versione vecchia" da "nessun ciclo".
        cycle: event.cycle ?? null,
      };
    case "job.failed":
      return { ...base, error: event.error };
    case "job.awaiting_input":
      // La domanda INTERA nel payload: un consumatore del webhook deve poter
      // capire cosa si sta chiedendo senza chiamare l'API.
      return {
        ...base,
        questionId: event.questionId,
        round: event.round,
        question: event.question,
        options: event.options,
        recommendedIndex: event.recommendedIndex ?? null,
        allowFreeText: event.allowFreeText,
      };
  }
}

/**
 * Compone il body posto al webhook per il formato dato, nella lingua `lang`
 * (default `"en"`). Unica fonte di verità condivisa da dispatch reale, anteprima
 * web e documentazione. I testi vengono da `@stubwise/i18n`; il markup
 * (emoji/ref/link) è applicato per formato.
 */
export function formatNotification(
  event: NotificationEvent,
  format: NotificationFormat,
  lang: Language = "en",
): FormattedNotification {
  const contentType = "application/json";
  switch (format) {
    case "slack":
      return { contentType, body: formatSlack(event, lang) };
    case "discord":
      return { contentType, body: formatDiscord(event, lang) };
    case "generic":
      return { contentType, body: formatGeneric(event, lang) };
  }
}

/**
 * Un evento d'esempio REALISTICO per ciascun `kind`, con i link ancorati a
 * `baseUrl`. Usato dall'anteprima dal vivo della UI e dagli esempi nella
 * documentazione: stessa forma del dispatch reale.
 */
export function sampleEvents(baseUrl: string): NotificationEvent[] {
  const base = baseUrl.replace(/\/+$/, "");
  return [
    {
      kind: "ticket.created",
      ticketNumber: 128,
      ticketTitle: "TypeError: cannot read 'id' of undefined al checkout",
      projectName: "negozio-web",
      source: "sdk_error",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-128" }),
    },
    {
      kind: "job.pr_opened",
      ticketNumber: 128,
      ticketTitle: "TypeError: cannot read 'id' of undefined al checkout",
      projectName: "negozio-web",
      prUrl: "https://github.com/acme/negozio-web/pull/342",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-128" }),
      costUsd: 0.18,
    },
    {
      kind: "job.pr_closed",
      ticketNumber: 128,
      ticketTitle: "TypeError: cannot read 'id' of undefined al checkout",
      projectName: "negozio-web",
      prUrl: "https://github.com/acme/negozio-web/pull/342",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-128" }),
    },
    {
      kind: "job.held",
      ticketNumber: 131,
      ticketTitle: "Aggiungere export CSV allo storico ordini",
      projectName: "negozio-web",
      type: "feature",
      effort: 4,
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-131" }),
    },
    {
      kind: "job.plan_review",
      ticketNumber: 131,
      ticketTitle: "Aggiungere export CSV allo storico ordini",
      projectName: "negozio-web",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-131" }),
    },
    {
      kind: "job.budget_held",
      ticketNumber: 131,
      ticketTitle: "Aggiungere export CSV allo storico ordini",
      projectName: "negozio-web",
      scope: "ticket",
      limitUsd: 2,
      spentUsd: 2.34,
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-131" }),
    },
    {
      kind: "job.failed",
      ticketNumber: 129,
      ticketTitle: "Pagamento non confermato dopo il redirect",
      projectName: "negozio-web",
      error: "test suite fallita dopo il fix (3 test rossi)",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-129" }),
    },
    {
      kind: "review.completed",
      ticketNumber: 133,
      ticketTitle: "Review PR #351 — refactor del carrello",
      projectName: "negozio-web",
      prUrl: "https://github.com/acme/negozio-web/pull/351",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-133" }),
      verdict: "approve",
    },
    {
      kind: "docs.limit_paused",
      projectName: "negozio-web",
      repositoryName: "negozio-web-api",
      docsUrl: appUrl(base, { to: "docs", projectCode: "NEG", repositorySlug: "negozio-web" }),
      reason: "provider_limit",
    },
    {
      kind: "docs.nightly_attention",
      reason: "plan_oversized",
      repositoryId: "8b1f6c2e-1111-4222-8333-444455556666",
      repositoryName: "negozio-web-api",
      projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc",
      projectName: "negozio-web",
      night: "2026-10-16",
      docsUrl: appUrl(base, { to: "docs", projectCode: "NEG", repositorySlug: "negozio-web" }),
      counts: { commits: 120, candidates: 40, newAreas: 9 },
      runs: 50,
      threshold: 50,
    },
    {
      kind: "monitor.alert",
      serverName: "web-prod-1",
      condition: "disk",
      detail: "disco al 93% (soglia 90%)",
      url: appUrl(base, { to: "server", projectCode: "NEG", serverCode: "SRV-2" }),
    },
    {
      kind: "monitor.recovered",
      serverName: "web-prod-1",
      condition: "disk",
      detail: "disco rientrato al 72%",
      url: appUrl(base, { to: "server", projectCode: "NEG", serverCode: "SRV-2" }),
    },
    {
      kind: "release.failed",
      projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc",
      releaseId: "5e3b1a2c-3333-4444-8555-666677778888",
      releaseCode: "NEG-V12",
      title: "Pagamenti: nuovo checkout",
      failedRun: "build",
      url: appUrl(base, { to: "release", projectCode: "NEG", releaseCode: "NEG-V12" }),
    },
    { kind: "release.merged", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", releaseId: "5e3b1a2c-3333-4444-8555-666677778888", releaseCode: "NEG-V12", title: "Pagamenti: nuovo checkout", url: appUrl(base, { to: "release", projectCode: "NEG", releaseCode: "NEG-V12" }) },
    { kind: "release.succeeded", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", releaseId: "5e3b1a2c-3333-4444-8555-666677778888", releaseCode: "NEG-V12", title: "Pagamenti: nuovo checkout", url: appUrl(base, { to: "release", projectCode: "NEG", releaseCode: "NEG-V12" }) },
    { kind: "pr.opened", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", repositoryName: "negozio-web", prNumber: 88, prUrl: "https://github.com/acme/negozio-web/pull/88", title: "Filtri per taglia", url: appUrl(base, { to: "pullRequest", projectCode: "NEG", repositoryId: "7b2c9d1e-4444-4555-8666-777788889999", prNumber: 88 }) },
    { kind: "pr.analysis_issues", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", repositoryName: "negozio-web", prNumber: 88, prUrl: "https://github.com/acme/negozio-web/pull/88", title: "Filtri per taglia", url: appUrl(base, { to: "pullRequest", projectCode: "NEG", repositoryId: "7b2c9d1e-4444-4555-8666-777788889999", prNumber: 88 }) },
    { kind: "pr.corrected", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", repositoryName: "negozio-web", prNumber: 88, prUrl: "https://github.com/acme/negozio-web/pull/88", title: "Filtri per taglia", url: appUrl(base, { to: "pullRequest", projectCode: "NEG", repositoryId: "7b2c9d1e-4444-4555-8666-777788889999", prNumber: 88 }) },
    { kind: "docs.release_note", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", repositoryName: "negozio-web", title: "Note del 13 novembre", url: appUrl(base, { to: "docs", projectCode: "NEG" }) },
    { kind: "support.request", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", requestCode: "NEG-R14", title: "Esportare gli ordini in PDF", customerName: "Mario Bianchi", url: appUrl(base, { to: "requests", projectCode: "NEG", requestId: "6a1b2c3d-5555-4666-8777-888899990000" }) },
    { kind: "server.diagnosis_ready", projectId: "3d2a9c1b-7777-4888-8999-aaaabbbbcccc", serverName: "web-prod-1", taskCode: "NEG-212", title: "Il container negozio-web riparte di continuo", url: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-212" }) },
    {
      kind: "job.awaiting_input",
      ticketNumber: 131,
      ticketTitle: "Aggiungere export CSV allo storico ordini",
      projectName: "negozio-web",
      ticketUrl: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-131" }),
      questionId: "7d4e9a1b-3333-4444-8555-666677778888",
      round: 1,
      question: "L'export deve includere gli ordini annullati?",
      options: [
        { label: "Solo gli ordini validi", consequence: "Il totale coincide con il fatturato." },
        { label: "Tutti, con una colonna di stato" },
      ],
      recommendedIndex: 0,
      allowFreeText: true,
    },
    {
      kind: "project.pulse",
      pulseId: "5b7c2e10-4444-4555-8666-777788889999",
      projectName: "negozio-web",
      projectUrl: appUrl(base, { to: "requests", projectCode: "NEG" }),
      idleDays: 4,
      question: "Nessun lavoro in corso su negozio-web da 4 giorni. Da quale proposta partiamo?",
      options: [
        {
          label: "Aggiungere export CSV allo storico ordini",
          consequence: "urgenza alta · effort 2",
        },
        { label: "Filtro per stato nella lista ordini", consequence: "urgenza media · effort 1" },
      ],
      recommendedIndex: 0,
      allowFreeText: false,
      proposals: [
        {
          backlogItemId: "6a155c3a-1111-4222-8333-444455556666",
          title: "Aggiungere export CSV allo storico ordini",
          urgency: "high",
          effort: 2,
        },
        {
          backlogItemId: "8931d96d-1111-4222-8333-444455556666",
          title: "Filtro per stato nella lista ordini",
          urgency: "medium",
          effort: 1,
        },
      ],
    },
    {
      kind: "project.brief",
      briefId: "3d9f6b12-1111-4222-8333-444455556666",
      projectName: "negozio-web",
      projectUrl: appUrl(base, { to: "project", projectCode: "NEG" }),
      periodStart: "2026-08-31",
      periodEnd: "2026-09-06",
      headline: "Settimana di consolidamento: nessuna funzione nuova, due bug chiusi.",
    },
    {
      kind: "google.proposal",
      proposalId: "9e4b1a72-5555-4666-8777-888899990000",
      source: "email",
      messageUrl: "https://mail.google.com/mail/u/0/#inbox/18f3a9c0d1e2f345",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectName: "negozio-web",
      signal: "request",
      from: "laura@cliente.test",
      subject: "Export degli ordini in CSV",
      receivedAt: "2026-09-07T08:14:00.000Z",
      question: "Laura chiede l'export CSV degli ordini. Come diamo seguito?",
      options: [
        {
          label: "Apri una voce di backlog su negozio-web",
          consequence: "Entra nel backlog di discovery, senza partire subito.",
        },
        { label: "Non fare nulla", consequence: "La email resta archiviata così." },
      ],
      // Allineate 1:1 con le opzioni qui sopra: è l'invariante dell'evento, e
      // l'esempio è anche il posto dove si vede a colpo d'occhio.
      actions: [
        {
          type: "create_backlog_item",
          projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
          title: "Export CSV dello storico ordini",
          body: "Richiesto via email da laura@cliente.test.",
        },
        { type: "ignore" },
      ],
      recommendedIndex: 0,
      allowFreeText: false,
    },
    {
      kind: "google.proposal_handed",
      proposalId: "9e4b1a72-5555-4666-8777-888899990000",
      source: "email",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectName: "negozio-web",
      projectUrl: appUrl(base, { to: "project", projectCode: "NEG" }),
      handedBy: "giulia@acme.test",
      signal: "request",
      from: "laura@cliente.test",
      subject: "Export degli ordini in CSV",
      receivedAt: "2026-09-07T08:14:00.000Z",
      question: "Giulia ti passa una email per negozio-web. Come diamo seguito?",
      options: [
        {
          label: "Apri una voce di backlog su negozio-web",
          consequence: "Entra nel backlog di discovery, senza partire subito.",
        },
        { label: "Non fare nulla", consequence: "La email resta archiviata così." },
      ],
      actions: [
        {
          type: "create_backlog_item",
          projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
          title: "Export CSV dello storico ordini",
          body: "Richiesto via email da laura@cliente.test.",
        },
        { type: "ignore" },
      ],
      // L'opzione «Sposta» e «Passa» della card d'origine (indici 1 e 2) non
      // ci sono: «Non fare nulla» era la quarta.
      sourceOptionIndices: [0, 3],
      recommendedIndex: 0,
      allowFreeText: false,
    },
    {
      kind: "request.created",
      requestKind: "bug",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectName: "negozio-web",
      title: "Il carrello si svuota al refresh",
      requesterEmail: "laura@cliente.test",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      merged: false,
      url: appUrl(base, { to: "task", projectCode: "NEG", taskCode: "NEG-134" }),
    },
    {
      kind: "security.alert",
      subject: "second_factor_reset",
      actorEmail: "giulia@acme.test",
    },
    {
      kind: "decision.requested",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      decisionId: "9a8b7c6d-1111-4222-8333-444455556666",
      question: "Teniamo il carrello per 30 o per 90 giorni?",
      askedByUserId: "3c4d5e6f-7777-4888-8999-aaaabbbbcccc",
    },
    {
      kind: "decision.answered",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      decisionId: "9a8b7c6d-1111-4222-8333-444455556666",
      question: "Teniamo il carrello per 30 o per 90 giorni?",
      answerSummary: "90 giorni",
      answeredByUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
    },
    {
      kind: "ticket.activity",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      change: "status",
      summary: "In review",
      actorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
    },
    {
      kind: "planning.changed",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      fromWeek: "2026-W46",
      toWeek: "2026-W47",
      fromAssigneeId: "3c4d5e6f-7777-4888-8999-aaaabbbbcccc",
      toAssigneeId: "3c4d5e6f-7777-4888-8999-aaaabbbbcccc",
      toAssigneeName: "Giulia Ferri",
      actorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
    },
    {
      kind: "task.assigned",
      ticketId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      ticketNumber: 57,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      actorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
    },
    {
      kind: "member.added",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      projectName: "Negozio",
      addedUserId: "3c4d5e6f-7777-4888-8999-aaaabbbbcccc",
      addedName: "Giulia Ferri",
      roleName: "Developer",
      actorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
      actorName: "Ada Lovelace",
      viaClaude: false,
      changeLogEntryId: null,
    },
    {
      kind: "closure.applied",
      closureId: "4b5c6d7e-1111-4222-8333-999988887777",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      targetKind: "task",
      targetId: "7c1d2e3f-aaaa-4bbb-8ccc-ddddeeeeffff",
      targetCode: "NEG-57",
      targetTitle: "Spostare il posizionamento di LK Hotel a Padova",
      source: "email",
      releaseCode: null,
    },
    {
      kind: "product_doc.mention",
      pageId: "6a7b8c9d-1111-4222-8333-444455556666",
      pageCode: "NEG-D12",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      commentId: "7b8c9d0e-2222-4333-8444-555566667777",
      authorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
      authorName: "Ada Lovelace",
    },
    {
      kind: "product_doc.updated",
      pageId: "6a7b8c9d-1111-4222-8333-444455556666",
      pageCode: "NEG-D12",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      revisionId: null,
    },
    {
      kind: "product_doc.question",
      pageId: "6a7b8c9d-1111-4222-8333-444455556666",
      pageCode: "NEG-D12",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      projectCode: "NEG",
      questionId: null,
    },
    {
      kind: "chat.mention",
      chatMessageId: "8d2e3f40-bbbb-4ccc-8ddd-eeeeffff0000",
      channelId: "9e3f4051-cccc-4ddd-8eee-ffff00001111",
      channelName: "general",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      authorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
      authorName: "Marta Rinaldi",
    },
    {
      kind: "chat.question",
      chatMessageId: "8d2e3f40-bbbb-4ccc-8ddd-eeeeffff0001",
      channelId: "9e3f4051-cccc-4ddd-8eee-ffff00001111",
      channelName: "general",
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      authorUserId: "5e6f7a8b-dddd-4eee-8fff-000011112222",
      authorName: "Marta Rinaldi",
    },
    ...(["automation.approval", "automation.failed", "automation.notify", "automation.paused"] as const).map((kind) => ({
      kind,
      projectId: "2e5a8c4b-9999-4aaa-8bbb-ccccddddeeee",
      automationId: "af3f4051-cccc-4ddd-8eee-ffff00002222",
      automationCode: "NEG-A1",
      automationName: "Onboarding cliente",
      runId: "bf3f4051-cccc-4ddd-8eee-ffff00003333",
      runNumber: 4,
      ...(kind === "automation.notify" ? { message: "Il cliente è pronto" } : {}),
    })),
    {
      kind: "api_key.webhook_disabled",
      keyId: "cf3f4051-cccc-4ddd-8eee-ffff00004444",
      keyName: "Dashboard Acme",
      webhookId: "df3f4051-cccc-4ddd-8eee-ffff00005555",
      webhookName: "Aggiornamenti task",
      host: "hooks.acme.example",
      reason: "failures",
    },
  ];
}

/** Una card delle Automations (area 7): i quattro kind hanno la stessa forma. */
export function isAutomationEvent(event: NotificationEvent): event is AutomationNotificationEvent {
  return event.kind === "automation.approval" || event.kind === "automation.failed" || event.kind === "automation.notify" || event.kind === "automation.paused";
}
