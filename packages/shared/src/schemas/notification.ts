import { decisionAutomationSchema } from "./decision-automation.js";
import { personRefSchema } from "./person-ref.js";
import { z } from "zod";
// Vive in `actor.ts` (per evitare un import circolare con `ticket.ts`, che ne
// ha bisogno per `planApprovedBy` della fase 7); ri-esportato più sotto perché
// questo file continua a usarlo anche internamente.
import { handledBySchema, viaClaudeShape, type HandledBy } from "./actor.js";
import { productDocClaudeCardSchema } from "./product-docs.js";
import { ticketPrioritySchema } from "./ticket.js";

/**
 * Schemi dell'INBOX: la forma con cui `/api/inbox` e `/api/me/*` parlano alla
 * SPA. Stanno in `@stubwise/shared` perché servono a due lati (validazione
 * lato server, tipi lato web) e nessuno dei due deve ridichiararli.
 *
 * Sono la proiezione HTTP dei tipi di `apps/server/src/services/inbox.ts`: le
 * stesse informazioni con le date in ISO 8601 invece che `Date`. La logica (chi
 * può fare cosa, come si calcolano le azioni) resta tutta nel servizio: qui c'è
 * solo il contratto.
 */

/**
 * Tipo di evento che ha generato la notifica: speculare all'enum Postgres
 * `notification_kind` (packages/db) e all'unione `NotificationKind` di
 * `@stubwise/notifications`. È ridichiarato invece di importato perché
 * `@stubwise/shared` finisce nel bundle browser e dipende dal solo `zod`: le
 * tre liste vanno tenute allineate a mano quando si aggiunge un kind.
 *
 * NB: qui NON si esporta un type alias, per non collidere con l'omonimo
 * `NotificationKind` di `@stubwise/notifications` nei file che importano
 * entrambi i package. Chi vuole il tipo usa `InboxItem["kind"]`.
 */
export const notificationKindSchema = z.enum([
  "ticket.created",
  "job.pr_opened",
  "job.pr_closed",
  "job.held",
  "job.plan_review",
  "job.budget_held",
  "review.completed",
  "job.failed",
  "docs.limit_paused",
  "monitor.alert",
  "monitor.recovered",
  "job.awaiting_input",
  "project.pulse",
  "project.brief",
  "google.proposal",
  "docs.nightly_attention",
  "request.created",
  "google.proposal_handed",
  "security.alert",
  "decision.requested",
  "decision.answered",
  "ticket.activity",
  "planning.changed",
  "task.assigned",
  // Area 4, Chat (fetta 1): una menzione diretta `@Nome` in un canale che chi
  // la riceve legge. Titolo, testo e link si DERIVANO a lettura.
  "chat.mention",
  // Area 4, Chat (fetta 2): un messaggio chiede una risposta a un membro del
  // canale (`asks_reply_of`). Come `chat.mention`, derivata a lettura.
  "chat.question",
  // Area 7, fetta 1 (0169): un passo che chiede un'approvazione (a chi decide),
  // un'esecuzione fallita (al proprietario), il passo `notify`, un'automazione
  // messa in pausa da sola (D5). Stato, testo e link si DERIVANO
  // dall'esecuzione a lettura, mai dal jsonb dell'evento.
  "automation.approval",
  "automation.failed",
  "automation.notify",
  "automation.paused",
  // Area 8, fetta 1 (0175): un rilascio fallito (le run di CI del commit di
  // merge), a chi ha `release.merge` nel progetto. Il link porta al rilascio.
  "release.failed",
  // Area 8, fetta 2 (0177): i tipi del catalogo degli avvisi (iscrizioni per
  // progetto). I destinatari li decide il catalogo, mai Slack (M3).
  "release.merged",
  "release.succeeded",
  "pr.opened",
  "pr.analysis_issues",
  "pr.corrected",
  "docs.release_note",
  // Area 8, fetta 3 (0179): Support. Una richiesta nata da una conversazione,
  // nel catalogo degli avvisi.
  "support.request",
  // Area 8, fetta 4b (0181): la diagnosi dell'analisi di un server, nel catalogo degli avvisi.
  "server.diagnosis_ready",
  // Area 10, F5 (0200, D-11 = b): una persona entra in un progetto. Alla persona
  // (obbligatorio) e a chi gestisce i membri (iscrizione), mai a chi ha agito.
  "member.added",
  // Area 11, F2 (0203, N-1 = a): la doc di prodotto nel catalogo degli avvisi. La
  // menzione è solo obbligatoria; `updated` e `question` le produce F5.
  "product_doc.mention",
  "product_doc.updated",
  "product_doc.question",
  // Chiusure automatiche (0253, `docs/plans/2026-11-30-chiusure-automatiche-design.md`
  // §5): una task o una richiesta chiusa DA SOLA perché una mail del thread dice
  // che è fatta. Nel catalogo degli avvisi (gruppo task, spegnibile), solo
  // `open` e l'igiene: nessuna decisione sulla card, «Riapri» sta sulla voce.
  "closure.applied",
  // Fetta 3 di «API pubbliche» (0261): un webhook di una chiave spento dopo 24 ore di errori.
  "api_key.webhook_disabled",
]);

/**
 * Stato di una riga d'inbox: `open` (da smaltire), `handled` (chiusa) o
 * `snoozed` (rinviata fino a `snoozedUntil`). Speculare all'enum Postgres
 * `notification_status`.
 */
export const inboxStatusSchema = z.enum(["open", "handled", "snoozed"]);
export type InboxStatus = z.infer<typeof inboxStatusSchema>;

/**
 * Azioni che una riga d'inbox può offrire. `open` è un link (non è eseguibile
 * lato server); `snooze` e `handled` hanno rotte dedicate; le decisionali
 * passano da `POST /api/inbox/:id/actions/:action`.
 *
 * `handled` non è offerta da TUTTI i kind: la domanda dell'agente
 * (`job.awaiting_input`) si chiude solo rispondendo. Chi decide è il catalogo di
 * `@stubwise/notifications`; qui c'è solo l'insieme dei valori ammessi.
 */
export const inboxActionSchema = z.enum([
  "approve_plan",
  "reject_plan",
  "relaunch",
  "answer",
  "open",
  "snooze",
  "handled",
  /**
   * Fase permessi (ruling R36): «Passa al progetto» sulla card di posta del
   * proprietario. DERIVATA A LETTURA dal server — offerta finché la proposta
   * è aperta e il proprietario, ORA, non ha il permesso di almeno una delle
   * sue azioni nel progetto — mai scritta nell'evento.
   */
  "hand_to_project",
]);
export type InboxAction = z.infer<typeof inboxActionSchema>;

/**
 * Sottoinsieme di {@link inboxActionSchema} accettato da
 * `POST /api/inbox/:id/actions/:action`: le sole azioni DECISIONALI. Le altre
 * arrivano dalle rotte dedicate `read`/`snooze`/`handled`.
 */
export const inboxDecisionActionSchema = z.enum([
  "approve_plan",
  "reject_plan",
  "relaunch",
  "answer",
  "hand_to_project",
]);
export type InboxDecisionAction = z.infer<typeof inboxDecisionActionSchema>;

/** Durate di rinvio ammesse dallo snooze. */
export const snoozeUntilSchema = z.enum(["1h", "tomorrow", "3d"]);
export type SnoozeUntil = z.infer<typeof snoozeUntilSchema>;

/** Il rinvio più lontano che lo snooze accetta come istante, in giorni da adesso. */
export const SNOOZE_MAX_DAYS = 30;

/**
 * Fino a quando rinviare (`POST /api/inbox/:id/snooze`, campo `until`): una
 * delle durate di {@link snoozeUntilSchema}, oppure un istante ISO 8601 col
 * fuso (10 dic 2026). L'istante serve all'app, che sa il fuso di chi guarda:
 * «domani alle 09:00» sono le 9 di chi guarda, e solo il client lo sa. Il
 * server lo accetta se è nel futuro ed entro {@link SNOOZE_MAX_DAYS} giorni,
 * misurati col suo orologio (400 `invalid_until` altrimenti). Additivo: le
 * durate restano valide per i client che conoscono solo quelle.
 */
export const snoozeTargetSchema = z.union([snoozeUntilSchema, z.iso.datetime({ offset: true })]);
export type SnoozeTarget = z.infer<typeof snoozeTargetSchema>;

export { handledBySchema, type HandledBy };

/**
 * Una delle alternative proposte dall'agente con `ask_user`: l'etichetta del
 * bottone e la conseguenza che la UI mostra sotto (assente quando l'agente non
 * l'ha scritta).
 */
export const agentQuestionOptionSchema = z.object({
  label: z.string(),
  consequence: z.string().optional(),
});
export type AgentQuestionOption = z.infer<typeof agentQuestionOptionSchema>;

/**
 * LA DOMANDA DELL'AGENTE, nella forma che serve a chi la deve far rispondere:
 * il testo, le alternative, quale è consigliata e se è ammesso il testo libero.
 *
 * È la forma CANONICA, ed è deliberatamente la stessa su due superfici che
 * prendono il dato da due posti diversi:
 *
 *  - la CARD D'INBOX la ricava dal payload `event` della notifica, che porta la
 *    domanda intera (evento autosufficiente: nessuna rilettura di
 *    `agent_questions` per disegnare una lista);
 *  - la PAGINA TICKET la legge dalla riga `agent_questions` via
 *    `GET /api/tickets/:id/questions`, che restituisce
 *    {@link ticketQuestionSchema} — questo schema PIÙ la risposta.
 *
 * Un solo componente di risposta le consuma entrambe, e per questo i nomi e le
 * convenzioni devono coincidere: `questionId` (non `id`) e `recommendedIndex`
 * OMESSO quando non c'è (non `null`), anche dove la colonna DB è nullable. La
 * normalizzazione la fa la rotta, non il client.
 *
 * Sulla card è OPZIONALE: se il payload dell'evento non supera più questa
 * validazione (riga scritta da una versione precedente) l'item arriva senza
 * `question` e la card degrada a testo — vedi il recinto per-item di
 * `listInbox`. Il `question` testuale è ridondante col `text` localizzato
 * dell'item, che lo include nella frase: è qui lo stesso perché il pannello
 * deve poterlo mostrare identico sulle due superfici.
 */
export const inboxQuestionSchema = z.object({
  questionId: z.uuid(),
  /**
   * OPZIONALE, e non per lassismo: il `round` conta i giri di `ask_user` sullo
   * stesso job, ed è quindi specifico della domanda dell'agente. Gli altri kind
   * con opzioni (il pulse proattivo, che di job non ne ha) hanno la stessa
   * forma senza averne uno. Chi ne ha uno lo porta ancora, e
   * {@link ticketQuestionSchema} lo ri-stringe a obbligatorio.
   */
  round: z.number().int().optional(),
  question: z.string(),
  options: z.array(agentQuestionOptionSchema),
  recommendedIndex: z.number().int().optional(),
  allowFreeText: z.boolean(),
});
export type InboxQuestion = z.infer<typeof inboxQuestionSchema>;

/**
 * Una PROPOSTA del pulse: la voce di backlog dietro l'opzione omonima, più i
 * metadati su cui il ranking l'ha ordinata.
 *
 * `urgency`/`effort` sono nullable come le colonne che li portano (una voce
 * appena nata può non averli ancora). `backlogItemId` è ciò che permette a un
 * consumatore non-visuale — il tool MCP — di dire *quale voce* è la proposta
 * numero 2, senza rileggere il payload della notifica.
 */
export const inboxPulseProposalSchema = z.object({
  backlogItemId: z.uuid(),
  title: z.string(),
  urgency: ticketPrioritySchema.nullable(),
  effort: z.number().int().nullable(),
});
export type InboxPulseProposal = z.infer<typeof inboxPulseProposalSchema>;

/**
 * IL CONTORNO DEL PULSE: ciò che la sua card deve poter dire e che
 * {@link inboxQuestionSchema} non porta — di quale progetto si parla, da quanti
 * giorni è fermo, e quali voci di backlog stanno dietro le opzioni.
 *
 * Blocco a parte e non campi sparsi su {@link inboxItemSchema}: i kind sono
 * tredici e uno solo ha queste informazioni: raccoglierle qui le tiene
 * assenti-o-complete invece di spargere quattro campi opzionali che nessun
 * altro kind valorizza. E non dentro `question.options[]`, che è lo schema
 * CONDIVISO con la domanda dell'agente e con la pagina ticket, dove un
 * `backlogItemId` non significherebbe nulla.
 *
 * ⚠️ **`proposals[i]` DESCRIVE `question.options[i]`**. L'indice che l'utente
 * sceglie viaggia su `options` e agisce su `proposals` (è la lista che
 * `proceedWithProposal` indicizza per trovare la voce da convertire): un
 * disallineamento non darebbe nessun errore, farebbe partire la voce
 * sbagliata. Chi popola questo blocco DEVE quindi verificare l'allineamento —
 * lo fa il recinto per-item di `listInbox`, che in caso di dubbio omette il
 * blocco invece di mentire.
 *
 * OPZIONALE come `question`, e per la stessa ragione: su un payload che il
 * server non ha saputo rileggere la card resta intera e senza contorno.
 */
export const inboxPulseSchema = z.object({
  projectName: z.string(),
  /** Da quanti giorni il progetto non ha lavoro in corso. */
  idleDays: z.number().int(),
  proposals: z.array(inboxPulseProposalSchema),
});
export type InboxPulse = z.infer<typeof inboxPulseSchema>;

/**
 * Il TIPO di un'azione dietro un'opzione di una proposta Google (fase 6).
 * Speculare all'unione `GoogleProposalAction` di `@stubwise/notifications`,
 * ridichiarato per la stessa ragione di {@link notificationKindSchema}:
 * `@stubwise/shared` finisce nel bundle browser e dipende dal solo `zod`.
 */
export const inboxGoogleActionTypeSchema = z.enum([
  /** Area 6, F2: una task, dalle proposte condivise della classificazione nuova. */
  "create_task",
  "create_backlog_item",
  "create_milestone",
  "update_ticket",
  "comment_ticket",
  "record_decision",
  "choose_project",
  /** Fase 7b: l'occorrenza di una serie con `action: "reminder"` — nessun oggetto creato. */
  "acknowledge_reminder",
  /**
   * 17 set 2026: sposta QUESTA proposta di posta su un altro progetto,
   * rifacendone i suggerimenti col contesto di quel progetto.
   *
   * ⚠️ **NON è `choose_project`, ed è deliberato.** Quel nome ha già DUE
   * semantiche opposte (sul padre riapre lo smistamento, sul figlio chiude
   * con `reassigned_project`) che CLAUDE.md vieta esplicitamente di
   * unificare: aggiungerne una terza allo stesso nome sarebbe precisamente
   * l'errore che quell'invariante esiste per impedire.
   *
   * Offerta SOLO sulle proposte di posta figlie (`source: "email"`): mai sul
   * calendario (che non ha fan-out — «di chi è» ha ancora una risposta sola)
   * e mai su uno smistamento (che ha già `choose_project`).
   */
  "reassign_project",
  /**
   * Fase permessi (22 ott 2026): un'opzione «Passa al progetto» scritta
   * nell'evento durante lo sviluppo. Non si genera (ruling R36: il gesto è
   * l'AZIONE d'inbox `hand_to_project`, derivata a lettura); se c'è, la card
   * la mostra spenta (`blockedIndices`).
   */
  "hand_to_project",
  "ignore",
]);
export type InboxGoogleActionType = z.infer<typeof inboxGoogleActionTypeSchema>;

/**
 * UNA azione della proposta come la vede la UI: **solo il tipo**, cioè una
 * DESCRIZIONE, non qualcosa da eseguire.
 *
 * ⚠️ Il payload dell'azione (progetto, ticket, titolo, testo del commento) NON
 * esce mai da qui, e non è una dimenticanza: quei campi servono al server, che
 * li rilegge dal jsonb della notifica quando l'utente conferma. Mandarli al
 * client vorrebbe dire che una superficie potrebbe rimandarli modificati — e a
 * quel punto la conferma non sarebbe più "esegui la proposta che hai letto" ma
 * "esegui quello che il client dice". L'indice scelto è l'unico dato che
 * viaggia verso il server, esattamente come per la domanda dell'agente.
 *
 * ⚠️ **Dal 17 set 2026 c'è UNA eccezione, e va letta per il suo scopo, non
 * come un'apertura.** L'azione `reassign_project` fa viaggiare un `projectId`
 * dal client al server, in un campo a sé di `AnswerGoogleProposalInput` (mai
 * dentro l'azione persistita, che non può portarlo: al momento della publish
 * il progetto di destinazione non esiste ancora come dato — è ciò che
 * l'utente sceglierà). **Non è ciò da cui questa invariante protegge**:
 * l'invariante protegge dal client che rimanda MODIFICATO un campo della
 * proposta che l'utente ha letto, e qui è il contrario — l'utente sta
 * scegliendo deliberatamente qualcosa che nella proposta non c'è, ed è tutto
 * il punto dell'azione. Non si esegue una proposta alterata: si esegue
 * un'azione il cui unico contenuto È una scelta umana.
 *
 * Le tre condizioni che la tengono stretta stanno nel server
 * (`answerGoogleProposal`), e vanno tutte e tre: `optionIndex` resta
 * OBBLIGATORIO (si conferma comunque un'opzione letta); `projectId` è
 * accettato SOLO quando l'azione risolta da quell'indice è
 * `reassign_project`, e su ogni altra azione è RIFIUTATO — non ignorato,
 * perché ignorarlo ne farebbe una porta di servizio che il prossimo che passa
 * usa «tanto c'è»; il progetto viene validato, e l'ACL resta `mailbox_owner`.
 *
 * Lo schema è `z.object`, quindi STRIPPA i campi in più: un payload che ne
 * contenesse resta valido e la UI ne vede solo il tipo.
 */
export const inboxGoogleActionSchema = z.object({ type: inboxGoogleActionTypeSchema });
export type InboxGoogleAction = z.infer<typeof inboxGoogleActionSchema>;

/**
 * IL CONTORNO DELLA PROPOSTA GOOGLE: ciò che la sua card deve poter dire e che
 * {@link inboxQuestionSchema} non porta — da chi arriva, con che oggetto,
 * quando, che segnale il worker ci ha riconosciuto e che tipo di azione sta
 * dietro ciascuna opzione.
 *
 * Stessa forma e stessa disciplina di {@link inboxPulseSchema}: blocco a parte
 * invece di campi sparsi su {@link inboxItemSchema} (un kind solo su quindici
 * li valorizza), e **`actions[i]` DESCRIVE `question.options[i]`** — chi popola
 * il blocco verifica l'allineamento e in caso di dubbio lo OMETTE, invece di
 * accostare l'i-esima azione all'i-esima opzione. Qui il prezzo di sbagliare è
 * più alto che sul pulse: la card direbbe "commenta il ticket" su un'opzione
 * che ne crea una milestone.
 *
 * `from` e `subject` sono TESTO NON FIDATO (li scrive chi ha mandato la email):
 * chi li rende su una superficie con markup li escapa.
 */
export const inboxGoogleSchema = z.object({
  /** Da dove nasce la proposta: una email in perimetro o un evento del calendario. */
  source: z.enum(["email", "calendar"]),
  /** Mittente della email o organizzatore dell'evento. NON FIDATO. */
  from: z.string(),
  /** Oggetto della email o titolo dell'evento. NON FIDATO. */
  subject: z.string(),
  /**
   * Quando la email è arrivata (o quando comincia l'appuntamento).
   *
   * `.catch(undefined)` e non un semplice `.optional()`: una data illeggibile
   * in un payload scritto da una versione precedente deve costare il solo
   * campo, non l'INTERO blocco di contorno.
   */
  receivedAt: z.iso.datetime().optional().catch(undefined),
  /** Il segnale che la classificazione ha riconosciuto nel messaggio. */
  signal: z.enum(["decision", "request", "deadline", "blocker", "none"]),
  actions: z.array(inboxGoogleActionSchema),
  /**
   * Fase 7b: `true` quando l'azione è già stata eseguita da una serie
   * `auto: true` — la card lo dice, invece di chiedere. Campo nuovo,
   * `.default(false)`: un payload scritto prima di questa fase non ce l'ha.
   */
  auto: z.boolean().optional().default(false),
  /**
   * Fase 7b (fix di review, Task 4): l'id con cui la card apre il dettaglio
   * `/mail/:source/:id` — SOLO per `source: "email"`, dove è
   * `email_proposals.id`. Per `"calendar"` è un `randomUUID()` senza
   * significato (`GoogleProposalEvent.proposalId`, `apps/worker/src/google/
   * proposal.ts`): un client lo ignora per quella sorgente, mai un link
   * costruito su un id casuale. `.optional()`: un payload scritto prima di
   * questo campo non ce l'ha.
   *
   * ⚠️ **Questo docblock metteva in guardia solo per il CALENDARIO, e su
   * quello sbagliava per difetto: la trappola per la POSTA era già
   * scattata** (corretto il 18 set 2026, dopo averla trovata in produzione).
   *
   * Diceva che un `proposalId` stabile per riga sarebbe stato pericoloso
   * perché `publishProposal` ritrovava la notifica appena scritta con
   * `event->>'proposalId' = … limit 1`, **senza ordinamento**, e
   * ripubblicando la stessa riga quel `limit 1` poteva restituire la
   * notifica VECCHIA. Tutto vero — ma per la posta l'id **è** stabile
   * (`email_proposals.id`) da sempre, quindi il caso che si descriveva come
   * ipotetico per il calendario era reale per l'email. Effetto:
   * `proposal_notification_id` finito su una notifica già chiusa e la card
   * visibile ORFANA, quindi non confermabile (`findSourceRow` cerca proprio
   * per quella colonna) — qualunque scelta rispondeva `proposal_stale`. Due
   * righe in produzione, una ancora aperta in inbox. Emerso con la
   * riattribuzione, che ripubblica la stessa riga di routine.
   *
   * **La trappola è chiusa alla radice**: `publishProposal` non cerca più
   * niente — `publishNotification` gli restituisce gli id delle righe che ha
   * scritto (vedi il suo docblock in `@stubwise/notifications`). Un `order
   * by` avrebbe reso il difetto raro, non impossibile.
   *
   * **Cosa resta vero, e perché il calendario tiene comunque un id casuale**:
   * `proposalId` è la chiave con cui `propagateHandled` chiude TUTTE le copie
   * di una proposta. Con un id stabile per riga, confermare una card chiude
   * anche le notifiche di pubblicazioni PRECEDENTI della stessa riga — che
   * per la posta è accettabile (sono già chiuse, ed è il comportamento
   * odierno) ma per il calendario non porterebbe nessun vantaggio: per aprire
   * l'appuntamento c'è {@link calendarEventId}, un campo a sé apposta.
   * Cambiarlo sarebbe quindi un rischio senza guadagno, non più una rottura.
   */
  proposalId: z.string().optional(),
  /**
   * App M3, Fase D: `calendar_events.id` dell'appuntamento, **solo per
   * `source: "calendar"`** — l'ancora con cui un client apre QUELL'evento
   * invece della sola card d'inbox (architettura §5 regola 2, "da una
   * notifica si arriva all'oggetto").
   *
   * `.optional()` come ogni campo nuovo di una risposta che l'app legge, e
   * qui serve davvero: le card di calendario pubblicate PRIMA di questa fase
   * non ce l'hanno, e un client che ne costruisse un link userebbe un id che
   * non esiste. Assente ⇒ si apre la GIORNATA e basta — che il client sa
   * comunque, perché per una proposta di calendario `receivedAt` è
   * `calendar_events.starts_at` (`buildCalendarProposalEvent`,
   * `apps/worker/src/google/proposal.ts`, che lo passa ad `assembleEvent`
   * come `receivedAt: event.startsAt`). È il motivo per cui il deep link del
   * calendario funziona anche sulle card storiche, senza nessun backfill:
   * il giorno c'era già.
   *
   * Il nome è `calendarEventId` e non `eventId` di proposito: in questo repo
   * "event" significa già due cose — l'evento di notifica (`notifications.
   * event`, il jsonb che contiene proprio questo campo) e l'appuntamento —
   * e questo schema è letto da due app.
   */
  calendarEventId: z.string().optional(),
  /**
   * 18 set 2026: l'id con cui la card chiede LA FONTE della proposta — il
   * testo che la classificazione ha davvero letto — a
   * `GET /api/me/mail/email/:id`. `null` per il calendario e per lo
   * smistamento (vedi sotto).
   *
   * ⚠️ **DERIVATO A LETTURA dal database, MAI scritto nel jsonb dell'evento,
   * e i due motivi sono diversi — entrambi buoni.**
   *
   * 1. *Le card già pubblicate.* L'evento è persistito al momento della
   *    publish: un campo scritto lì ce l'avrebbero solo le card FUTURE, e
   *    quelle già in inbox resterebbero senza per sempre. È l'errore fatto il
   *    17 set 2026 con `reassign_project`, scoperto solo quando il maintainer
   *    ha aperto una card vecchia e il bottone non c'era — e costato la
   *    riscrittura a mano di 8 notifiche in produzione. Derivato a lettura
   *    vale per tutte, vecchie e nuove, senza toccare una riga di dati.
   * 2. *Il jsonb non è affidabile su questo.* {@link proposalId} dovrebbe già
   *    essere `email_proposals.id`, ma lo è solo dalle card pubblicate dopo
   *    il fix di App M3 Fase C: prima `assembleEvent` ci metteva un
   *    `randomUUID()` che non apre nessun dettaglio. Questo campo lo risolve
   *    invece dalla riga che POSSIEDE la notifica
   *    (`email_proposals.proposal_notification_id`), che è un fatto del
   *    database.
   *
   * Chi è tentato di «ottimizzarlo» spostandolo nell'evento alla publish
   * rilegga i due punti qui sopra: risparmierebbe una query per batch e
   * romperebbe ogni card già in inbox.
   *
   * **`null` per `calendar` e per `email_triage`, e non è una lacuna**: una
   * proposta di calendario non ha una classificazione AI (nasce da regole su
   * titolo e partecipanti), quindi «cosa ha letto il modello» lì non vuol
   * dire niente; e uno smistamento vive sul PADRE, senza riga
   * `email_proposals`. Un client che riceve `null` non mostra il blocco.
   *
   * ⚠️ **Non è `email_messages.id`**, anche se ciò che si vuole è l'estratto
   * DI QUEL messaggio: `GET /api/me/mail/:source/:id` per `source: "email"`
   * risolve a partire da `email_proposals.id` (vedi `resolveEmailMessage`).
   * Passarle un id di messaggio darebbe 404.
   */
  sourceProposalId: z.string().nullable().default(null),
  /**
   * Revisione del lotto 6 della parità MCP (I1): solo su una card di una
   * proposta CONDIVISA del calendario (lotto 9), `calendar_proposals.id`,
   * l'id con cui la proposta si decide (`/api/me/mail/proposals/:id/*`).
   * DERIVATO a lettura da `calendar_proposal_recipients`, mai dall'evento.
   * Un campo a sé apposta: {@link sourceProposalId} resta `null` per il
   * calendario. Additivo: assente altrove e da un server più vecchio.
   */
  calendarProposalId: z.string().optional(),
  /**
   * Gli indici delle opzioni che si possono SCEGLIERE INSIEME («una mail, più
   * azioni e più progetti», 26 set 2026): le azioni proposte dal modello,
   * quando sono almeno due. `[]` = scelta singola, come prima.
   *
   * ⚠️ **Derivato a lettura, mai scritto nell'evento** (invariante di
   * CLAUDE.md): `readGoogle` lo calcola con `multiSelectableIndices` dalle
   * `actions`, così vale anche per le card già in inbox. I client lo LEGGONO
   * e non ricalcolano la regola.
   *
   * `.default([])` come ogni campo nuovo che l'app legge: un server più
   * vecchio non lo manda. Il web lo difende con `?? []` (fa un cast).
   */
  multiSelectIndices: z.array(z.number().int().nonnegative()).default([]),
  /**
   * COSA È STATO DECISO su una proposta già gestita («una proposta decisa
   * mostra la decisione», 27 set 2026): l'esito della riga che la possiede,
   * con le etichette delle opzioni scelte. `null` su una proposta ancora
   * aperta, o quando la riga non si ritrova.
   *
   * ⚠️ **Derivato a lettura, mai scritto nell'evento** (invariante di
   * CLAUDE.md): `readGoogle` lo compone dall'esito in colonna
   * (`outcome.chosenIndices`, scritto alla conferma) e dalle `options`
   * dell'evento, che è immutabile — quindi un indice punta sempre alla stessa
   * etichetta. Le proposte decise PRIMA di questo campo non hanno gli indici:
   * `chosen` è `[]`, e i client mostrano solo chi e quando.
   *
   * `.nullable().default(null)`: un server più vecchio non lo manda. Il web
   * lo difende con `?? null` (fa un cast, non un parse).
   */
  decision: z
    .object({
      status: z.enum(["actioned", "ignored", "failed"]),
      /** Le etichette delle opzioni scelte, nell'ordine della card. */
      chosen: z.array(z.string()),
      /** Solo per `failed`: l'errore tecnico, corto. */
      error: z.string().nullable(),
    })
    .nullable()
    .default(null),
  /**
   * Fase permessi (22 ott 2026): gli indici delle opzioni che CHI GUARDA non
   * può confermare, perché gli manca nel progetto il permesso che l'azione
   * chiede (`permissionForProposalAction` di `@stubwise/notifications`).
   * Confermarle risponde 403; i client le mostrano spente e, sulla card del
   * proprietario, il server offre l'azione `hand_to_project`.
   *
   * ⚠️ **Derivato a lettura dal server**, coi permessi ATTUALI di chi guarda:
   * il client lo LEGGE e non deduce la regola dal proprio ruolo (spec: «il
   * client non deduce permessi»). `.default([])`: un server più vecchio non
   * lo manda. Il web lo difende con `?? []`.
   */
  blockedIndices: z.array(z.number().int().nonnegative()).default([]),
  /**
   * Fase permessi: `true` sulla card del PROPRIETARIO quando la proposta è
   * stata passata al progetto (esiste una card `google.proposal_handed` per
   * la stessa riga). L'esito, quando un decisore conferma o scarta, arriva in
   * `decision` come per ogni proposta. Derivato a lettura, `.default(false)`.
   */
  handed: z.boolean().default(false),
  /**
   * Rimandi, lotto 4 (§2): sulla card di chi DECIDE una proposta condivisa
   * passata, chi l'ha passata. Derivato a lettura da `email_proposals`
   * (`handed_by_user_id`), mai dall'evento; uno sconosciuto (r.1414) arriva
   * `{ id: "hidden-<n>", name: null }`. null sulle altre card. Additivo.
   * (Non `handedBy`: quel nome è già dell'evento delle passate di prima,
   * l'email di chi passa.)
   */
  handedByUser: z.object({ id: personRefSchema, name: z.string().nullable() }).nullable().default(null),
  /**
   * Rimandi, lotto 4 (§2, il prototipo `proposalDecided`): sulla card di chi
   * decide una passata, la proposta l'ha già decisa qualcuno (non è più
   * aperta). Derivato a lettura. Additivo, `.default(false)`.
   */
  proposalDecided: z.boolean().default(false),
});
export type InboxGoogle = z.infer<typeof inboxGoogleSchema>;
export type InboxGoogleDecision = NonNullable<InboxGoogle["decision"]>;

/**
 * La risposta umana COME VIENE PERSISTITA in `agent_questions.answer`: l'indice
 * dell'opzione scelta, oppure il testo libero. È la forma canonica del dato —
 * `packages/db` ci tipa la colonna jsonb e il worker ci rilegge la decisione per
 * il prompt di ripresa — e sta qui perché nessuno dei due lati la ridichiari.
 */
export const agentQuestionAnswerSchema = z.union([
  z.object({ optionIndex: z.number().int().nonnegative() }),
  z.object({ text: z.string() }),
]);
export type AgentQuestionAnswer = z.infer<typeof agentQuestionAnswerSchema>;

/**
 * Una Q&A dell'agente come la restituisce `GET /api/tickets/:id/questions`: la
 * domanda ({@link inboxQuestionSchema}, stessi nomi e stesse convenzioni) PIÙ la
 * risposta e chi l'ha data.
 *
 * `extend` e non una dichiarazione a parte: è ciò che rende impossibile far
 * divergere le due superfici: se un giorno la domanda guadagna un campo, lo
 * guadagnano insieme e il pannello di risposta continua a consumarle entrambe
 * senza normalizzare nulla a mano.
 *
 * `answer` è `null` sia sulla domanda ancora aperta sia su una risposta che non
 * è più leggibile (jsonb di una versione precedente): `answeredAt` distingue i
 * due casi, ed è lui che il client deve guardare per sapere se una risposta c'è
 * stata.
 */
export const ticketQuestionSchema = inboxQuestionSchema.extend({
  /**
   * RI-STRETTO a obbligatorio: sulla card d'inbox il `round` è opzionale perché
   * lì la stessa forma serve anche a kind che non hanno giri (il pulse), ma qui
   * la sorgente è la colonna `agent_questions.round`, che c'è SEMPRE. Allentare
   * anche questo contratto — che non ne ha bisogno — costringerebbe la pagina
   * ticket a difendersi da un'assenza impossibile.
   */
  round: z.number().int(),
  /** Job che ha posto la domanda: la pagina ticket ci ancora la risposta. */
  jobId: z.uuid(),
  askedAt: z.iso.datetime(),
  answer: agentQuestionAnswerSchema.nullable(),
  answeredAt: z.iso.datetime().nullable(),
  answeredBy: handledBySchema.nullable(),
});
export type TicketQuestion = z.infer<typeof ticketQuestionSchema>;

/** Corpo di `GET /api/tickets/:id/questions`: le Q&A in ordine cronologico. */
export const ticketQuestionsSchema = z.array(ticketQuestionSchema);

/** Tetto per una risposta in testo libero (allineato al servizio). */
export const ANSWER_TEXT_MAX_CHARS = 4000;

/**
 * Corpo di una RISPOSTA a una domanda: ESATTAMENTE uno dei due campi.
 *
 * Non è la union persistita ({@link agentQuestionAnswerSchema}) ma un oggetto
 * con due campi opzionali più un refine, per una ragione pratica: un client che
 * manda `{}` o entrambi i campi deve ricevere un errore di validazione che
 * NOMINA il problema, mentre una union di oggetti gli risponderebbe con l'unione
 * degli errori dei due rami ("optionIndex richiesto" *e* "text richiesto"), che
 * non aiuta nessuno.
 *
 * La validazione di MERITO — indice dentro le opzioni davvero persistite, testo
 * libero ammesso da quella domanda — non sta qui: dipende dalla riga
 * `agent_questions` e vive in `answerQuestion`.
 *
 * ⚠️ Lo usano anche le rotte delle domande di un TICKET e del BACKLOG, dove
 * una scelta multipla non ha senso: per questo `optionIndices` NON è qui ma
 * in {@link inboxAnswerBodySchema}, che vale solo per l'inbox.
 */
export const answerBodySchema = z
  .object({
    optionIndex: z.number().int().nonnegative().optional(),
    text: z.string().max(ANSWER_TEXT_MAX_CHARS).optional(),
  })
  .refine((v) => (v.optionIndex === undefined) !== (v.text === undefined), {
    message: "provide exactly one of optionIndex or text",
  });
export type AnswerBody = z.infer<typeof answerBodySchema>;

/**
 * Corpo di `POST /api/inbox/:id/actions/answer`: ESATTAMENTE uno fra
 * `optionIndex`, `optionIndices` e `text`.
 *
 * `optionIndices` sceglie più opzioni INSIEME su una card di posta con
 * `multiSelectIndices` («una mail, più azioni e più progetti», 26 set 2026).
 * È FACOLTATIVO: un client vecchio manda `optionIndex` e continua a
 * funzionare. Il merito — almeno un indice, nessun doppione, tutti fra quelli
 * sommabili — lo controlla il server, che risponde `invalid_answer`; su una
 * domanda dell'agente, dove una scelta multipla non esiste, lo rifiuta allo
 * stesso modo.
 *
 * Uno schema a sé e non un allargamento di {@link answerBodySchema}: quello
 * lo usano anche le domande di un ticket e del backlog, i cui gestori leggono
 * solo `optionIndex` e `text`.
 */
export const inboxAnswerBodySchema = z
  .object({
    optionIndex: z.number().int().nonnegative().optional(),
    optionIndices: z.array(z.number().int().nonnegative()).optional(),
    text: z.string().max(ANSWER_TEXT_MAX_CHARS).optional(),
  })
  .refine(
    (v) => [v.optionIndex, v.optionIndices, v.text].filter((field) => field !== undefined).length === 1,
    { message: "provide exactly one of optionIndex, optionIndices or text" },
  );
export type InboxAnswerBodyFields = z.infer<typeof inboxAnswerBodySchema>;

/**
 * L'esito di una review, sulla card di `review.completed` (F8 del ciclo di
 * correzione post-PR, 1 ott 2026): è ciò che decide il TONO della card, e
 * nient'altro — il testo lo dice già `text`.
 *
 * - `approved` — la review approva;
 * - `changes_requested` — chiede modifiche (con o senza un ciclo dietro);
 * - `stopped_at_cap` — il ciclo automatico si è fermato al tetto dei giri
 *   (`cycle.stoppedReason: "cap"`, o `cycle.stopped` senza motivo su un evento
 *   pubblicato prima del campo);
 * - `review_failed` — la review non è riuscita dentro una serie automatica
 *   (C10b, `isReviewFailedEvent` di `@stubwise/notifications`).
 *
 * DERIVATO A LETTURA dal server, dall'evento persistito (verdetto e ciclo sono
 * fatti del momento della publish): nessun campo nuovo nell'evento, e vale
 * anche per le card già in inbox. Un enum CHIUSO qui, che i client leggono
 * attraverso `readerSchema` (un valore futuro arriva come `UNKNOWN`).
 */
export const inboxReviewOutcomeSchema = z.enum([
  "approved",
  "changes_requested",
  "stopped_at_cap",
  "review_failed",
]);
export type InboxReviewOutcome = z.infer<typeof inboxReviewOutcomeSchema>;

/**
 * Se la card di una review chiede ATTENZIONE: l'UNICA regola del tono,
 * condivisa da web e app. Tono «tutto bene» SOLO per una review che approva;
 * attenzione per ogni altro esito noto o ignoto (un valore futuro non è una
 * buona notizia finché nessuno l'ha insegnato al client).
 *
 * `null` — un kind che non è una review, un evento illeggibile o un server di
 * prima del campo — NON chiede attenzione: la card resta col tono di prima.
 *
 * ⚠️ Prende `null`, non `undefined`, apposta: un campo ASSENTE (il web fa un
 * cast e non un parse; nei test dell'app il client è un doppio) va portato a
 * `null` dal chiamante con `?? null` nel punto di lettura. Il tipo lo impone,
 * e la difesa resta visibile dove serve invece di sparire qui dentro.
 */
export function reviewOutcomeNeedsAttention(outcome: string | null): boolean {
  return outcome !== null && outcome !== "approved";
}

/**
 * Una riga d'inbox pronta per la UI. `text` è già localizzato nella lingua del
 * destinatario e `actions` è calcolato (kind + stato del job + ruolo di chi
 * guarda): il client non deve dedurre nulla, disegna quello che riceve.
 *
 * `url` è ASSENTE quando il payload dell'evento non ne contiene uno
 * utilizzabile: la card si mostra senza link invece di portare l'utente su
 * `undefined`.
 */
export const inboxItemSchema = z.object({
  id: z.uuid(),
  kind: notificationKindSchema,
  status: inboxStatusSchema,
  text: z.string(),
  url: z.string().optional(),
  actions: z.array(inboxActionSchema),
  /**
   * Presente solo sui kind CON OPZIONI (`KINDS_WITH_OPTIONS` di
   * `@stubwise/notifications`: la domanda dell'agente e il pulse proattivo), e
   * solo se il payload dell'evento è leggibile: è ciò che permette alla card di
   * offrire i bottoni delle opzioni invece del solo testo.
   */
  question: inboxQuestionSchema.optional(),
  /**
   * Il contorno del pulse (progetto, giorni di fermo, voci dietro le opzioni):
   * presente solo sul kind `project.pulse`, e solo se il payload è leggibile e
   * ALLINEATO a `question.options` — vedi {@link inboxPulseSchema}.
   */
  pulse: inboxPulseSchema.optional(),
  /**
   * Il contorno della proposta Google (mittente, oggetto, data, segnale, tipi
   * delle azioni): presente solo sul kind `google.proposal`, e solo se il
   * payload è leggibile e ALLINEATO a `question.options` — vedi
   * {@link inboxGoogleSchema}.
   *
   * `.optional()` come `question` e `pulse`, e qui la regola non è stilistica:
   * è l'invariante «verso l'app mobile solo cambi additivi». Un campo nuovo e
   * obbligatorio in questa risposta romperebbe il parse su ogni telefono che
   * parla con un server più vecchio (rollback, istanza self-hosted non
   * aggiornata) — vedi il test che parsa un item SENZA questo blocco.
   */
  google: inboxGoogleSchema.optional(),
  /**
   * Riassunto "in breve" (fase 5): due o tre frasi in linguaggio non tecnico su
   * cosa il piano cambia o su cosa fa la PR. Presente solo sui kind che ne
   * hanno uno — piano da approvare, PR aperta, review completata — e solo se il
   * riassunto è stato davvero generato.
   *
   * `.optional()` e non `.nullable()`, come `question` e `pulse`: un riassunto
   * che non c'è è un campo ASSENTE, non un `null` da distinguere nella UI.
   */
  summary: z.string().optional(),
  /**
   * L'esito della review, solo su `review.completed` (vedi
   * {@link inboxReviewOutcomeSchema}); `null` su ogni altro kind e su un
   * evento che non si lascia leggere. `.nullable().default(null)`: un server
   * più vecchio non lo manda, e l'app deve restare leggibile (CLAUDE.md, solo
   * cambi additivi).
   */
  reviewOutcome: inboxReviewOutcomeSchema.nullable().default(null),
  /** L'id, o `hidden-project-<n>` per un progetto che chi legge non vede più (registro, A11 r.1414). */
  projectId: z.string().min(1).nullable(),
  ticketId: z.uuid().nullable(),
  /**
   * Il codice della task della card (`<CODICE>-<number>`, integrazione area
   * 2): DERIVATO a lettura dal ticket, mai scritto nell'evento, quindi c'è
   * anche sulle card di prima e segue un codice di progetto cambiato. `null`
   * senza ticket. `.optional()`: un server più vecchio non lo manda.
   */
  taskCode: z.string().nullable().optional(),
  /**
   * La task della card è stata ELIMINATA («Elimina task», fetta 3.0 della
   * chat): derivato a lettura dalla lapide, mai scritto nell'evento. La card
   * resta com'era, senza link (`url` assente) e con «Task eliminata».
   */
  objectGone: z.boolean().default(false),
  /**
   * Area 8, F2: un avviso del catalogo arrivato a chi legge da OBBLIGATORIO,
   * col motivo (`merged`, `pr_author`, `task_author`…): «ti arriva perché…» e
   * niente «Non avvisarmi più» (il server lo rifiuta). Letto dalla SUA card:
   * è un fatto scritto alla pubblicazione, per destinatario, non derivabile
   * dopo. `null` per gli altri. Additivo.
   */
  alertMandatory: z.string().nullable().default(null),
  /**
   * Revisione del lotto 1 della parità MCP (I2): solo sulle card
   * `decision.requested`, la richiesta di decisione di ADESSO — l'id (scritto
   * nell'evento alla publish: un fatto), la domanda, le opzioni e se è ancora
   * aperta, DERIVATI a lettura dalla riga `decision_requests` (le opzioni
   * l'evento non le porta). Con questi l'MCP risponde
   * (`answer_decision_request`). `null` per una richiesta che non c'è più.
   * Additivo: assente sugli altri kind e da un server più vecchio.
   */
  decisionRequest: z
    .object({
      decisionId: z.uuid(),
      question: z.string(),
      options: z.array(z.string()),
      open: z.boolean(),
      /** Sviluppo prodotti, fetta 4.2 (D10): «chiesta dall'automazione …», derivato a lettura. Additivo. */
      automation: decisionAutomationSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  /**
   * Area 8, F4a: solo sulle card `monitor.*`, il codice del server
   * (`SRV-<n>`) per il link dell'app, DERIVATO a lettura dall'id nel link
   * dell'evento (vale anche per le card di prima). `null` per gli altri kind e
   * per un server tolto. Additivo.
   */
  serverCode: z.string().nullable().default(null),
  /**
   * Area 10, F5 (D-11 = b): sulle card `member.added`, chi ha ANNULLATO quell'ingresso
   * con «Annulla» di Claude («Undone by …»). DERIVATO a lettura dal registro
   * delle modifiche (la voce d'ingresso, la sua azione, la voce che la annulla),
   * mai dal jsonb: vale per le card vecchie e scavalca un jsonb che dicesse
   * altro. Una rimozione a mano NON è un annullamento. Additivo.
   */
  undoneBy: z.object({ id: personRefSchema, name: z.string() }).nullable().default(null),
  /**
   * Area 10, F5 (richiesta di 94): sulle card `member.added`, i pezzi delle due
   * frasi del prototipo, che il renderer compone nella lingua di chi guarda.
   * DERIVATI a lettura: `addedName` e `actorName` null se chi guarda non vede
   * quella persona (R-G5, `visiblePersonIds`) o non c'è più; `roleName` il
   * nome di ADESSO del ruolo, null se il ruolo non c'è più. Additivo.
   */
  memberAdded: z
    .object({
      addedUserId: personRefSchema,
      addedName: z.string().nullable(),
      roleName: z.string().nullable(),
      actorName: z.string().nullable(),
      /**
       * Workspace (lotto 3): l'ingresso in una workspace, non in un progetto.
       * Il nome di ADESSO e i suoi progetti che chi legge vede, derivati a
       * lettura (null e [] per una card di progetto, o una workspace eliminata). Additivi.
       */
      workspaceId: z.uuid().nullable().default(null),
      workspaceName: z.string().nullable().default(null),
      projectIds: z.array(z.uuid()).default([]),
    })
    .nullable()
    .default(null),
  /**
   * Area 4, Chat (fetta 1): solo sulle card `chat.mention` e (fetta 2)
   * `chat.question`, il messaggio che
   * nomina chi legge, DERIVATO a lettura (canale, thread, chi scrive, un
   * estratto). `null` per gli altri kind, un messaggio eliminato o un canale
   * che chi legge non vede più (allora `objectGone`). Additivo.
   */
  chat: z
    .object({
      channelId: z.uuid(),
      channelName: z.string(),
      messageId: z.uuid(),
      threadRootId: z.uuid().nullable(),
      authorId: z.uuid().nullable(),
      authorName: z.string(),
      excerpt: z.string(),
      /**
       * Registro, A4 r.169: il gruppo che ha avvisato chi legge («@channel»,
       * «@<Reparto>»), derivato a lettura dal messaggio di adesso; null se chi
       * legge è nominato a nome. Additivo.
       */
      group: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  /**
   * Area 11, F2: sulle card `product_doc.*`, la pagina (e per una menzione il
   * commento) DERIVATI a lettura: codice e titolo di ADESSO, la radice del
   * filo, chi ha scritto (`authorName` null se chi guarda non lo vede, R-G5).
   * Su `updated` e `question` i campi del commento sono null.
   * `null` per gli altri kind, o se la pagina o il commento non ci sono più o
   * chi guarda non legge più i Docs del progetto (allora `objectGone`, e la
   * frase non dice né codice né chi). Additivo.
   */
  productDoc: z
    .object({
      pageId: z.uuid(),
      pageCode: z.string(),
      pageTitle: z.string(),
      projectCode: z.string(),
      commentId: z.uuid().nullable(),
      threadRootId: z.uuid().nullable(),
      authorId: z.string().nullable(), // l'id, o `hidden-<n>` per chi chi guarda non conosce (r.1414)
      authorName: z.string().nullable(),
      /**
       * Solo per una menzione: il testo del commento di ADESSO, al più 200
       * caratteri, derivato dalla riga del commento (mai dal jsonb). Additivo.
       */
      excerpt: z.string().nullable().default(null),
      /** Area 11, F5: solo `updated` e `question`, quello che dice la card (`productDocClaudeCardSchema`). Additivo. */
      claude: productDocClaudeCardSchema.nullable().default(null),
    })
    .nullable()
    .default(null),
  /**
   * Area 7 (fetta 1): solo sulle card `automation.*`, lo stato dell'esecuzione
   * DERIVATO a lettura: se aspetta ancora chi legge (`waitingOnYou`) e, per
   * un'approvazione, se nel frattempo qualcuno ha deciso (`decided`: la card
   * degli altri lo dice). `null` per gli altri kind, o se l'automazione non
   * c'è più o chi legge non la vede (allora `objectGone`). Additivo.
   */
  automation: z
    .object({
      automationCode: z.string(),
      automationName: z.string(),
      runCode: z.string().nullable(),
      runStatus: z.string().nullable(),
      waitingOnYou: z.boolean(),
      decided: z.boolean(),
    })
    .nullable()
    .default(null),
  jobId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  snoozedUntil: z.iso.datetime().nullable(),
  handledAt: z.iso.datetime().nullable(),
  handledBy: handledBySchema.nullable(),
  /**
   * «via Claude» (chat, fetta 3): la notifica nasce da un'azione di Claude
   * per conto di `viaClaudeRequesterId` («Claude per conto di X»). DERIVATI a
   * lettura da `notifications.via_claude_action_id`, mai scritti nel jsonb:
   * valgono anche per le card pubblicate prima.
   */
  ...viaClaudeShape,
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

/** Pagina dell'inbox: `nextCursor` null quando non c'è altro da leggere. */
export const inboxPageSchema = z.object({
  items: z.array(inboxItemSchema),
  nextCursor: z.string().nullable(),
  /**
   * Quante notifiche soddisfano i FILTRI della richiesta — gemello di
   * `ticketPageSchema.total`, cursore escluso e `.optional()` per le stesse
   * ragioni: vedi il docblock là.
   *
   * ⚠️ Resta un conteggio PER UTENTE, come tutta questa rotta: filtrato per
   * progetto dice quante notifiche ha CHI GUARDA su quel progetto, mai
   * quante ne esistono. Chi lo mostra scriva la didascalia di conseguenza.
   */
  total: z.number().int().optional(),
});
export type InboxPage = z.infer<typeof inboxPageSchema>;

/**
 * Numero di notifiche non lette (la campanella). Oggetto e non numero nudo per
 * poter crescere senza rompere il client.
 */
export const unreadCountSchema = z.object({ count: z.number().int() });
export type UnreadCount = z.infer<typeof unreadCountSchema>;

/** «Segna tutte come lette» (`POST /api/inbox/read-all`): quante ne ha segnate. */
export const inboxReadAllResultSchema = z.object({ count: z.number().int().min(0) });
export type InboxReadAllResult = z.infer<typeof inboxReadAllResultSchema>;

/**
 * Esito di `POST /api/inbox/:id/snooze`. `nullable` per difesa: la scadenza la
 * calcola il DB e c'è sempre, ma il contratto non deve poter far esplodere la
 * serializzazione se un giorno mancasse.
 */
export const snoozeResultSchema = z.object({ snoozedUntil: z.iso.datetime().nullable() });
export type SnoozeResult = z.infer<typeof snoozeResultSchema>;

/**
 * Esito di un'azione DECISIONALE (`POST /api/inbox/:id/actions/:action`).
 *
 * `changedNotificationIds` è la ragion d'essere della risposta: una decisione
 * chiude in blocco TUTTE le copie della stessa notifica (anche di altri
 * utenti), e il client aggiorna quelle righe senza ricaricare l'inbox.
 * `jobId` è presente solo quando l'azione ha toccato un job (approva/rilancia).
 *
 * `ticketId`/`ticketNumber` compaiono solo sul "Procedi" del pulse
 * (`project.pulse`), l'unica azione che CREA un ticket: la proposta scelta
 * diventa un ticket `task` e la card lo linka subito ("▶️ Avviato: #42") invece
 * di mandare l'utente a cercarlo.
 */
export const inboxActionResultSchema = z.object({
  kind: notificationKindSchema,
  jobId: z.uuid().optional(),
  ticketId: z.uuid().optional(),
  ticketNumber: z.number().int().positive().optional(),
  /**
   * Come è NATO il run del "Procedi" — `runStatus` e non `status`, che su una
   * riga d'inbox significa già un'altra cosa (aperta/gestita/rinviata).
   *
   * Sono due esperienze diverse e le superfici le dicono con parole diverse:
   * col piano ereditato dalla voce il job è GIÀ fermo sul gate
   * (`awaiting_plan_approval`), senza piano parte `queued` e sarà il worker a
   * fermarsi a piano pronto. Promettere il primo stato nel secondo caso
   * manderebbe l'utente a cercare un'approvazione che ancora non esiste.
   *
   * Presente solo sul "Procedi" riuscito del pulse: nessun'altra azione avvia
   * un run da zero.
   */
  runStatus: z.enum(["queued", "awaiting_plan_approval"]).optional(),
  changedNotificationIds: z.array(z.uuid()),
});
export type InboxActionResult = z.infer<typeof inboxActionResultSchema>;

/**
 * Corpo d'errore delle rotte d'AZIONE dell'inbox: l'errore standard
 * `{ code, message }` (stessa forma di `errorSchema` lato server) più i DATI che
 * servono alla UI per dire cosa è successo invece di un generico conflitto. Il
 * nome è sul MITTENTE (le rotte azione), non sul singolo caso: lo stesso body
 * copre tutti i loro errori.
 *
 * `handledBy` risponde alla domanda "chi l'ha già fatto?" (`already_handled`);
 * `ticketId`/`ticketNumber` a "cosa è comunque riuscito?" — li porta il 409
 * `run_not_started` del "Procedi" del pulse, l'unico errore che lascia dietro
 * di sé qualcosa di utile: il ticket è nato, il run no, e la card deve poterlo
 * LINKARE per farlo lanciare a mano. Senza dati strutturati quel link si
 * potrebbe costruire solo estraendo il numero dal `message`, che è inglese e
 * non è contratto.
 *
 * Tutti opzionali: lo stesso 409 copre anche `job_in_flight`, `plan_not_pending`
 * e `proposal_stale`, che non hanno né un autore da nominare né un ticket da
 * offrire; `code` lo è perché gli errori di validazione Zod non lo valorizzano.
 */
export const inboxActionErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string(),
  handledBy: handledBySchema.optional(),
  ticketId: z.uuid().optional(),
  ticketNumber: z.number().int().positive().optional(),
});
export type InboxActionError = z.infer<typeof inboxActionErrorSchema>;

/**
 * Progetti seguiti dall'utente: è l'insieme COMPLETO, sia in lettura che in
 * scrittura (il PUT sostituisce, non aggiunge).
 */
export const projectFollowsSchema = z.object({ projectIds: z.array(z.uuid()) });
export type ProjectFollows = z.infer<typeof projectFollowsSchema>;

/**
 * Preferenze di notifica dell'utente: i canali OPZIONALI su cui recapitare —
 * oggi la sola push sui device mobili (`users.notify_push`; il DM Slack è
 * andato via con R2, la sua colonna con R3). L'inbox in-app non è disattivabile: è la superficie
 * primaria, non un canale.
 *
 * Questa è la forma in LETTURA: i canali ci sono tutti, sempre. Un client deve
 * poter sapere lo stato completo senza indovinare i campi assenti — ed è per
 * questo che non è lo stesso schema del body di scrittura, che invece è una
 * patch (vedi {@link notificationPrefsUpdateSchema}).
 */
export const notificationPrefsSchema = z.object({
  push: z.boolean(),
});
/**
 * Non ha consumatori diretti: web e api-client usano `…Update` (scrittura) e
 * `…View` (lettura). Resta esportato perché è la forma di lettura da cui la
 * view deriva, e nominarla è ciò che tiene distinte le due semantiche.
 */
export type NotificationPrefs = z.infer<typeof notificationPrefsSchema>;

/**
 * Body di `PUT /api/me/notification-prefs`: una PATCH, non una sostituzione.
 * I campi presenti si applicano, gli assenti restano come sono.
 *
 * Tutto opzionale per una ragione precisa: l'app mobile NON viaggia
 * nell'immagine del server, e una versione installata mesi fa continua a
 * mandare il body che conosceva. Se i campi fossero obbligatori, aggiungere un
 * canale renderebbe 400 ogni richiesta delle app vecchie — un cambio rompente
 * in SCRITTURA, speculare a un campo tolto da una risposta. Con la patch,
 * aggiungere un canale è additivo in entrambe le direzioni.
 *
 * Un body vuoto `{}` è una patch senza campi, quindi un no-op legittimo (204),
 * non un errore: non c'è niente di ambiguo da segnalare a chi lo manda, e un
 * 400 costringerebbe ogni client a un controllo che il server sa già fare.
 * Resta invece 400 un campo presente col tipo sbagliato.
 *
 * `.strict()` non è un'eccezione ma il precedente del repo per questa forma:
 * `backlog.ts` fa la stessa cosa (tutti i campi opzionali + strict) per la
 * stessa ragione. Dal R3 una `slackDm` di un client vecchio è un 400.
 * Su una patch lo strip è pericoloso in un modo che su un body a campi
 * obbligatori non è: con tutti i campi opzionali, `{ pussh: false }` sarebbe
 * ripulito a
 * `{}` e risponderebbe 204, cioè un typo indistinguibile da un successo.
 * Finché i campi erano obbligatori quel caso dava 400 per un effetto
 * collaterale (mancava un campo); rendendo il body una patch quella
 * protezione è sparita, e `.strict()` la rimette di proposito. La chiave
 * sconosciuta diventa un 400 con dentro il nome che non conosciamo, che è
 * l'informazione che serve a chi ha sbagliato a scrivere.
 */
export const notificationPrefsUpdateSchema = notificationPrefsSchema.partial().strict();
export type NotificationPrefsUpdate = z.infer<typeof notificationPrefsUpdateSchema>;

/**
 * La forma in lettura di `GET /api/me/notification-prefs`: le preferenze, e
 * basta (il contesto `slackLinked` è andato via con Slack, R3). Un nome a sé
 * perché è la vista che i client leggono, distinta dal body di scrittura.
 */
export const notificationPrefsViewSchema = notificationPrefsSchema;
export type NotificationPrefsView = z.infer<typeof notificationPrefsViewSchema>;

/**
 * Tetto del token push, in BYTE della codifica UTF-8.
 *
 * Il numero non è scelto per stile: la colonna `device_tokens.token` è
 * `unique`, quindi ha dietro un indice btree, e Postgres rifiuta una voce
 * d'indice sopra **2704 byte** con `index row size … exceeds btree version 4
 * maximum 2704` (SQLSTATE 54000). Un token che passa la validazione e sfonda
 * quel limite non dà un 400: dà un **500**, perché l'errore arriva
 * dall'insert. La validazione deve quindi stare comodamente SOTTO 2704, non
 * "vicino": 1024 byte sono 5× un token FCM (~163 caratteri) e 16× uno APNs (64
 * esadecimali), cioè tutto il margine che serve senza avvicinarsi al muro.
 *
 * ⚠️ **In byte, non in caratteri, e la differenza non è pedanteria.** `.max()`
 * di Zod conta unità UTF-16, e un carattere BMP fuori ASCII (CJK, per dirne
 * una) è 1 unità ma 3 byte: con un tetto di 1024 CARATTERI si passa la
 * validazione con 3072 byte e si torna dritti al 500. Misurato: 1024 CJK
 * casuali = 3072 byte → 500, e falliscono anche 900 caratteri (2700 byte),
 * perché il limite è sulla voce d'indice INTERA, non sul solo valore, e
 * l'intestazione della tupla mangia i byte che mancano.
 */
const PUSH_TOKEN_MAX_BYTES = 1024;

/**
 * Il token del servizio di push del sistema operativo (APNs o FCM), dichiarato
 * una volta sola perché lo usano sia la registrazione sia la cancellazione: se
 * i due tetti divergessero, esisterebbe un token registrabile e non
 * cancellabile.
 *
 * Il tetto in caratteri c'è per dare un errore leggibile nel caso normale (un
 * token è ASCII, quindi un byte per carattere e i due limiti coincidono); il
 * controllo in byte è quello che PROTEGGE, ed è l'unico che regge sul testo
 * multibyte. Il perché del numero sta su {@link PUSH_TOKEN_MAX_BYTES}.
 *
 * ESPORTATO perché lo riusa anche il contratto del relay push
 * (`pushRelayTokenSchema` in `./push.ts`): un token che passa la registrazione
 * deve essere spedibile, e l'unico modo di garantirlo è che sia lo STESSO
 * schema, non due tetti tenuti allineati a mano.
 */
// Istanziato una volta sola: il refine gira su ogni registrazione.
const tokenByteLength = new TextEncoder();

export const pushTokenSchema = z
  .string()
  .min(1)
  .max(PUSH_TOKEN_MAX_BYTES)
  .refine((value) => tokenByteLength.encode(value).length <= PUSH_TOKEN_MAX_BYTES, {
    message: `token too long: max ${PUSH_TOKEN_MAX_BYTES} bytes`,
  });

/**
 * Body di `PUT /api/me/devices`: la registrazione del token push di UN device.
 *
 * `token` lo assegna il dispositivo, non noi, e può cambiare — l'app lo
 * ri-registra a ogni avvio e a ogni rotazione. È lui la chiave della riga
 * (unique in `device_tokens`), non l'utente: la registrazione è quindi un
 * UPSERT idempotente, non una creazione.
 *
 * Da quella unique globale discende che **chi conosce il token di un device
 * altrui se lo può intestare**, e vale la pena essere precisi sulla DIREZIONE
 * del danno, perché l'intuizione la sbaglia: non è «leggo le notifiche
 * altrui». La riga mappa token → utente, quindi intestandomi il token della
 * vittima ottengo che **le MIE notifiche arrivano sul SUO telefono** e lei
 * smette di riceverne. È un disservizio per lei più una fuga dei MIEI dati
 * verso uno schermo che non controllo — un'aggressione poco attraente, e
 * raggiungibile solo da chi il token ce l'ha già (dal telefono, dal nostro DB,
 * o dai log: per questo il token non sta MAI in un path, vedi
 * il body di `POST /api/me/devices/delete`, tolta con R2). In cambio, senza il passaggio di proprietà,
 * il telefono su cui l'utente A esce e B entra sbatterebbe contro la unique e
 * non riceverebbe MAI più una push, senza nessun errore visibile. Il baratto
 * è accettato con cognizione, non per inerzia.
 *
 * `platform` è speculare al CHECK `device_tokens_platform_chk` di
 * `packages/db`. Le due liste non hanno un guardiano dedicato che le confronti
 * — `@stubwise/shared` finisce nel bundle browser e non può importare
 * `@stubwise/db` — ma la divergenza pericolosa (un valore in più QUI, che il
 * DB rifiuterebbe con un 23514 a runtime) è fermata dal typecheck: la rotta
 * passa `request.body.platform` a un insert Drizzle tipato sui valori del
 * CHECK, e un valore in più non ci entra. Verificato, non supposto.
 *
 * `appVersion` è OPZIONALE, e non solo perché la colonna è nullable: è il
 * modello dei campi che verranno. L'app mobile non viaggia nell'immagine del
 * server, e un campo NUOVO e OBBLIGATORIO in questo body renderebbe 400 ogni
 * registrazione delle versioni già installate — cioè quei telefoni
 * smetterebbero di ricevere push al primo deploy. L'invariante «solo cambi
 * additivi» vale anche in SCRITTURA: ogni campo aggiunto qui dopo il primo
 * rilascio dell'app nasce opzionale.
 *
 * NON è `.strict()`, al contrario di {@link notificationPrefsUpdateSchema}, e
 * la differenza non è una svista: là TUTTI i campi sono opzionali, quindi lo
 * strip trasformerebbe `{ pussh: false }` in `{}` e un typo diventerebbe un
 * 204 bugiardo. Qui i campi che contano sono obbligatori — un typo su
 * `platform` o `token` resta un 400 per campo mancante — e l'unico strip
 * possibile è su `appVersion`, che è un dato diagnostico: perderlo non fa
 * credere a nessuno di aver salvato qualcosa che non è stato salvato. In
 * cambio, un'app più nuova del server che mandasse un campo ancora ignoto
 * continua a registrarsi invece di prendere un 400.
 */
export const deviceRegistrationSchema = z.object({
  platform: z.enum(["ios", "android"]),
  token: pushTokenSchema,
  appVersion: z.string().min(1).max(64).optional(),
});
export type DeviceRegistration = z.infer<typeof deviceRegistrationSchema>;
