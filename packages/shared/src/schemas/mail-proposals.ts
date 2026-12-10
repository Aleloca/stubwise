import { z } from "zod";
import { itemClosureSchema } from "./closures.js";
import { personRefSchema } from "./person-ref.js";

/**
 * LE PROPOSTE DELLA POSTA, CONDIVISE (area 6, fetta 2, D4): una proposta per
 * email (Message-ID) e progetto, vista dai destinatari in Stubwise membri del
 * progetto, chiusa per tutti dal primo che decide. È la forma di
 * `GET /api/me/mail/proposals` (elenco e per id) e dei suoi esiti.
 *
 * I permessi (`canConfirm`, `canHand`, `canReassign`, `blockedIndices`) e chi
 * manca nel progetto (`outsiders`) li calcola il SERVER: il client li legge,
 * non li deduce. Ogni campo oltre l'identità nasce con un default.
 */

/** I tipi d'azione che una proposta della posta porta. */
export const mailProposalActionTypeSchema = z.enum([
  "create_task",
  "create_backlog_item",
  "update_ticket",
  "comment_ticket",
  "create_milestone",
  "record_decision",
  // F3b: il promemoria di una serie del calendario («Visto»).
  "acknowledge_reminder",
  "choose_project",
]);
export type MailProposalActionType = z.infer<typeof mailProposalActionTypeSchema>;

/**
 * Un'azione proposta. `args` dipende dal tipo (vedi il piano della F2, §4):
 * `create_task` {title, description, assigneeId, dueDate}, `create_backlog_item`
 * {title, description}, `update_ticket` {ticketId, patch}, `comment_ticket`
 * {ticketId, body}, `create_milestone` {name, dueDate}, `record_decision`
 * {ticketId?}, `choose_project` {projectIds}. `label` è già in parole.
 */
export const mailProposalActionSchema = z.object({
  type: mailProposalActionTypeSchema,
  args: z.record(z.string(), z.unknown()).default({}),
  label: z.string().default(""),
});
export type MailProposalAction = z.infer<typeof mailProposalActionSchema>;

/** Una persona come la proposta la mostra (mai l'email). */
export const mailProposalPersonSchema = z.object({ userId: z.uuid(), name: z.string() });
/**
 * Chi ha deciso o passato la proposta (registro, A11 r.1414): a chi non lo
 * conosce arriva `hidden-<n>` col nome vuoto. Gli incaricati e i destinatari
 * (`outsiders`, `sharedWith`) restano veri: chi compare nell'email è
 * conosciuto per quella proposta (decisione di 46 del 23 nov 2026).
 */
export const mailProposalDeciderSchema = z.object({ userId: personRefSchema, name: z.string() });

/** Cosa è nato da una conferma: una task, una richiesta, … col suo codice. */
export const mailProposalResultSchema = z.object({
  kind: z.enum(["task", "request", "milestone", "comment", "decision", "ticket_update"]),
  id: z.string(),
  code: z.string().nullable().default(null),
});

/** Da dove viene la proposta, per la riga d'origine in «Da decidere». */
export const mailProposalOriginSchema = z.object({
  threadId: z.string(),
  accountId: z.uuid(),
  from: z.string(),
  subject: z.string().nullable().default(null),
});

/** F3b: l'origine di una proposta del CALENDARIO (accanto a `origin`, che è dell'email). */
export const mailProposalCalendarOriginSchema = z.object({
  eventId: z.uuid(),
  title: z.string().nullable().default(null),
  startsAt: z.iso.datetime(),
  allDay: z.boolean().default(false),
});

/** F5a: l'origine di una proposta di una riunione registrata. `threadId` è della MIA copia dell'email, se l'ho. */
export const mailProposalMeetingOriginSchema = z.object({
  noteId: z.uuid(),
  eventId: z.uuid().nullable().default(null),
  threadId: z.string().nullable().default(null),
  /** La casella della MIA copia (con `threadId`); null se non l'ho ricevuta. */
  accountId: z.uuid().nullable().default(null),
  title: z.string().nullable().default(null),
  at: z.iso.datetime(),
});

/**
 * `expired` (revisione della #164, 29 nov 2026): una proposta che nessuno ha
 * deciso e che non si decide più — scaduta (la classificazione di prima,
 * migrazione 0249; un appuntamento uscito dalla finestra) o SUPERATA da una
 * mail successiva dello stesso thread. Un valore nuovo è additivo per i client
 * (`readerSchema` lo apre come `UNKNOWN`).
 */
export const mailProposalStatusSchema = z.enum(["open", "confirmed", "ignored", "handed", "failed", "expired"]);
export type MailProposalStatus = z.infer<typeof mailProposalStatusSchema>;

/**
 * Il ruolo di una FONTE della proposta (date e fonti, 10 dic 2026):
 * `origin` la mail d'origine; `superseded` la mail d'origine di una proposta
 * che questa ha SUPERATO (riproposta, stesso progetto); `auto_done` una mail
 * che ha chiuso alcune azioni (`email_proposals.auto_done`); `closure` una
 * chiusura `applied` della proposta intera (mail o rilascio); `seems_done`
 * una riga `suggested` («Sembra fatta»). Additivo: `readerSchema` apre un
 * valore ignoto.
 */
export const mailProposalSourceRoleSchema = z.enum(["origin", "superseded", "auto_done", "closure", "seems_done"]);
export type MailProposalSourceRole = z.infer<typeof mailProposalSourceRoleSchema>;

/**
 * Una fonte della proposta, derivata a LETTURA (mai nel jsonb della
 * notifica). Le regole di privacy sono quelle delle chiusure
 * (`docs/invariants/closures.md`): fra thread `from` e `subject` li vede solo
 * chi è fra gli indirizzi della mail, agli altri null («Una mail»). Mai il
 * corpo. `thread` + `messageId` sono la COPIA di chi guarda: c'è solo se
 * quella mail sta in una sua casella, e allora la fonte si apre; altrimenti
 * null e niente link. `at`: quando la mail è arrivata, o il merge del rilascio.
 */
export const mailProposalSourceSchema = z.object({
  kind: z.enum(["email", "release"]).default("email"),
  role: mailProposalSourceRoleSchema,
  at: z.string().nullable().default(null),
  from: z.string().nullable().default(null),
  subject: z.string().nullable().default(null),
  thread: z.object({ accountId: z.uuid(), threadId: z.string() }).nullable().default(null),
  messageId: z.uuid().nullable().default(null),
  releaseId: z.uuid().nullable().default(null),
  releaseCode: z.string().nullable().default(null),
  /** Le azioni che quella fonte riguarda (indici come `actions`); vuoto = la proposta intera. */
  actionIndices: z.array(z.number().int()).default([]),
});
export type MailProposalSource = z.infer<typeof mailProposalSourceSchema>;

export const mailProposalSchema = z.object({
  id: z.uuid(),
  /** `email_messages.id` del messaggio, nella casella di chi guarda. */
  /** F3b: `calendar` = una proposta da un evento (allora `messageId` è null e c'è `calendarOrigin`). */
  kind: z.enum(["email", "calendar", "meeting"]).default("email"),
  messageId: z.uuid().nullable().default(null),
  projectId: z.uuid(),
  status: mailProposalStatusSchema,
  createdAt: z.string(),
  /** L'estratto letto dal modello. NON FIDATO. */
  excerpt: z.string().default(""),
  /**
   * Il riassunto della classificazione (`classification.summary`), scritto dal
   * modello: NON FIDATO. Esce SOLO su una «Quale progetto?» (nessuna azione:
   * è l'unica descrizione di cosa chiede la mail), a chi vede la mail e TUTTI
   * i candidati; altrove null (invariante «La proposta CONDIVISA»). Additivo
   * (10 dic 2026): un server di prima non lo manda (null).
   */
  summary: z.string().nullable().default(null),
  actions: z.array(mailProposalActionSchema).default([]),
  canConfirm: z.boolean().default(false),
  /**
   * «Già fatta» (1 dic 2026): chi guarda può eseguire le azioni creandone il
   * risultato GIÀ nello stato finale (`POST …/already-done`). La regola è
   * quella della conferma, calcolata dal SERVER: il client la legge, non la
   * deduce da `canConfirm`. Un server di prima non la manda: falso, e il
   * bottone non c'è (la sua rotta non esiste).
   */
  canAlreadyDone: z.boolean().default(false),
  canHand: z.boolean().default(false),
  canReassign: z.boolean().default(false),
  /**
   * Si possono modificare i campi delle azioni (`edits`)? Vero sulle proposte
   * condivise ancora da decidere, falso su quelle di prima (il servizio di
   * prima non conosce le modifiche: `invalid_edits`). Un server che non lo
   * manda: falso.
   */
  editable: z.boolean().default(false),
  /** Gli indici delle azioni che chi guarda non può confermare. */
  blockedIndices: z.array(z.number().int()).default([]),
  /** Incaricati proposti che NON sono membri del progetto. */
  outsiders: z.array(mailProposalPersonSchema).default([]),
  decidedBy: mailProposalDeciderSchema.nullable().default(null),
  decidedAt: z.string().nullable().default(null),
  /** La conferma parziale: le azioni eseguite (vuoto = tutte o nessuna). */
  confirmedIndices: z.array(z.number().int()).default([]),
  results: z.array(mailProposalResultSchema).default([]),
  /**
   * Decisa con «Già fatta»: lo stato resta `confirmed` (le azioni sono state
   * eseguite) e questo campo dice che i risultati sono nati già chiusi.
   * Additivo: un server di prima non lo manda (falso).
   */
  alreadyDone: z.boolean().default(false),
  /**
   * Chiusa DA SOLA perché una mail del thread la dice fatta (3 dic 2026): le
   * azioni sono girate come «Già fatta» senza persona (`alreadyDone` vero,
   * `decidedBy` null, `results` coi codici). Il client la dice «Chiusa da
   * sola: una mail dice che è fatta» invece di «Segnata già fatta da …».
   * Additivo: un server di prima non lo manda (falso).
   */
  closedByMessage: z.boolean().default(false),
  error: z.string().nullable().default(null),
  handedAt: z.string().nullable().default(null),
  handedBy: mailProposalDeciderSchema.nullable().default(null),
  /** Gli ALTRI destinatari membri che la vedono (mai i ccn). */
  sharedWith: z.array(mailProposalPersonSchema).default([]),
  origin: mailProposalOriginSchema.nullable().default(null),
  calendarOrigin: mailProposalCalendarOriginSchema.nullable().default(null),
  /** F5a: l'origine di una proposta di una RIUNIONE registrata (`kind: "meeting"`). */
  meetingOrigin: mailProposalMeetingOriginSchema.nullable().default(null),
  /** Chiusure automatiche: la chiusura che l'ha risolta (una mail del thread), con «Riapri». Additivo. */
  closure: itemClosureSchema.optional(),
  /**
   * Proposte superate, parte C (9 dic 2026): un RILASCIO del progetto sembra
   * averla risolta («Sembra fatta · rilascio <codice>»). Derivato a lettura
   * dalla riga `closures` `suggested` con fonte `release`, solo su una
   * proposta aperta; mai una card a sé, e non chiude niente: decidono i
   * bottoni di sempre. Additivo: un server di prima non lo manda (null).
   *
   * Chiusure fra thread e per azione (0263): anche da una MAIL incerta
   * (`kind: "mail"`, l'oggetto e mai il corpo), e su alcune AZIONI
   * (`actionIndices`, vuoto = la proposta intera). Ogni campo nuovo ha il suo
   * default: la forma di prima (`{ releaseId, code }`) è un rilascio.
   */
  seemsDoneBy: z
    .object({
      kind: z.enum(["release", "mail"]).default("release"),
      releaseId: z.uuid().nullable().default(null),
      code: z.string().nullable().default(null),
      emailMessageId: z.uuid().nullable().default(null),
      subject: z.string().nullable().default(null),
      actionIndices: z.array(z.number().int()).default([]),
    })
    .nullable()
    .default(null),
  /**
   * Chiusura per azione (0263): le azioni chiuse DA SOLE mentre la proposta
   * resta aperta, con ciò che è nato (null se l'azione non fa nascere una voce)
   * e quando. Derivato a lettura da `email_proposals.auto_done`, mai dal jsonb
   * della notifica. Additivo: un server di prima non lo manda ([]).
   */
  autoDone: z.array(z.object({ index: z.number().int(), result: mailProposalResultSchema.nullable(), at: z.string() })).default([]),
  /**
   * Date e fonti (10 dic 2026). `createdAt` qui sopra resta la nascita di
   * QUESTA riga (l'ordine di «Da decidere» la segue: una riproposta porta
   * novità e resta in alto). `chainCreatedAt` è la nascita della CATENA, la
   * data che le card mostrano come «Creata»: la proposta più vecchia fra
   * quelle che questa ha superato (stesso progetto); null se non ne supera
   * nessuna (allora vale `createdAt`). `updatedAt` è l'ultima modifica VERA:
   * la nascita di questa se ne supera altre, un'azione chiusa da sola, una
   * chiusura `applied`; null se non è mai cambiata. Additivi: un server di
   * prima non li manda (null).
   */
  chainCreatedAt: z.string().nullable().default(null),
  updatedAt: z.string().nullable().default(null),
  /** Le fonti in ordine cronologico (vedi {@link mailProposalSourceSchema}). Additivo: []. */
  sources: z.array(mailProposalSourceSchema).default([]),
});
export type MailProposal = z.infer<typeof mailProposalSchema>;

export const mailProposalListSchema = z.object({ items: z.array(mailProposalSchema) });
export type MailProposalList = z.infer<typeof mailProposalListSchema>;

/**
 * L'esito di una decisione (`POST /api/me/mail/proposals/:id/{confirm,
 * confirm-with-members,already-done,ignore,hand,reassign,choose-project}`), 200. Gli
 * errori sono `ApiError` col codice: 409 `already_handled` (con `decidedBy`),
 * 403 `forbidden`, 400 `invalid_*`, 404 `not_found`.
 */
/**
 * L'esito di una decisione. UN oggetto con lo stato in un enum, e non una
 * `discriminatedUnion`: `readerSchema` apre l'enum (un esito nuovo arriva al
 * client vecchio come UNKNOWN) mentre una discriminatedUnion resterebbe
 * chiusa (il guardiano di `reader.test.ts` lo vieta, review F3).
 */
export const mailProposalDecisionSchema = z.object({
  status: z.enum(["confirmed", "failed", "ignored", "handed", "moved"]),
  /** `confirmed`: cosa è nato. */
  results: z.array(mailProposalResultSchema).default([]),
  /** `confirmed` da «Già fatta» (`…/already-done`): i risultati sono nati già chiusi. Additivo. */
  alreadyDone: z.boolean().default(false),
  /** `failed`: il codice. */
  error: z.string().nullable().default(null),
  /** `moved` («Sposta», «Quale progetto?»): il progetto scelto, dove la proposta nuova è in analisi. */
  projectId: z.uuid().nullable().default(null),
});
export type MailProposalDecision = z.infer<typeof mailProposalDecisionSchema>;
