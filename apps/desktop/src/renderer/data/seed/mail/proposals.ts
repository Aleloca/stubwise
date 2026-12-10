import type { MailProposal } from "../../types";
import { daysFromToday } from "../dates";
import { at } from "./helpers";
import { EXTREME_MESSAGES } from "./extremes";
import { MEETING_MESSAGES, MEETING_MESSAGE_IDS } from "./meetings";
import { MESSAGE_IDS, PROJECT_MESSAGES } from "./messages";

// Le proposte della posta, una per email (Message-ID) e progetto: task,
// richieste, aggiornamenti e commenti; per l'email incerta fra AUD e MKX una
// «scegli il progetto» (`chooseProject`), con le azioni già pronte per
// ciascun candidato. Il suo `projectId` è il primo candidato: la proposta
// non è ancora di nessun progetto, e la vede chi è membro di uno dei due.

const sourceOf = (id: string): string => {
  const m = [...PROJECT_MESSAGES, ...MEETING_MESSAGES, ...EXTREME_MESSAGES].find((x) => x.id === id);
  if (!m) throw new Error(`Unknown mail message: ${id}`);
  return m.messageId;
};

/** Ancora aperta: nessuno ha deciso. */
const undecided = (): Pick<
  MailProposal,
  "status" | "decidedById" | "decidedAt" | "resultCodes" | "error" | "handedAt" | "handedById"
> => ({
  status: "open",
  decidedById: null,
  decidedAt: null,
  resultCodes: [],
  error: null,
  handedAt: null,
  handedById: null,
});

export const MAIL_PROPOSALS: MailProposal[] = [
  // Condivisa fra Giulia, Matteo e Laura (tutti e tre in AUD), ancora aperta.
  {
    id: "mp-aud-billing-vat",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.shared),
    projectId: "prj-aud",
    actions: [
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Add the VAT number column to the billing export",
          description:
            "Our accountant can't reconcile the monthly billing export without the customer's VAT number. We need it for the close on Monday 26 October.",
          assigneeId: "p-marco",
          dueDate: daysFromToday(3),
        },
        summary: "Create in AUD: “Add the VAT number column to the billing export” · Marco Bellini",
      },
    ],
    excerpt:
      "Could you add a VAT number column to the CSV export? We need it for the close on Monday 26 October.",
    createdAt: at(6, "09:22"),
    ...undecided(),
    // Proposte superate, parte C: la nota di AUD-V3 («Invoices with the VAT
    // number») sembra averla risolta; la card lo dice, decidono le persone.
    seemsDoneBy: { kind: "release", releaseId: "rel8-aud-3", code: "AUD-V3", emailMessageId: null, subject: null, actionIndices: [] },
  },
  // Già confermata da Matteo: il commento è sulla task dei callback.
  {
    id: "mp-aud-callbacks-monday",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.confirmed),
    projectId: "prj-aud",
    actions: [
      {
        fn: "addComment",
        args: {
          taskId: "t-aud-9",
          body: "The client reports that callbacks scheduled for Monday morning still fire one hour late for the Rome office; the other days are right.",
        },
        summary: "Comment on AUD-9 · Monday callbacks still an hour late",
      },
    ],
    excerpt:
      "The callbacks scheduled for Monday morning still fire one hour late for the Rome office. The other days look right.",
    createdAt: at(2, "08:07"),
    status: "confirmed",
    decidedById: "p-matteo",
    decidedAt: at(2, "09:15"),
    resultCodes: ["AUD-9"],
    error: null,
    handedAt: null,
    handedById: null,
  },
  // STW, aperta: Giulia (Contributor) può crearla.
  {
    id: "mp-stw-copy-freeze",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.stwHigh),
    projectId: "prj-stw",
    actions: [
      {
        fn: "createTask",
        args: {
          projectId: "prj-stw",
          title: "Finish the onboarding copy before the preview freeze",
          assigneeId: "p-giulia",
          dueDate: daysFromToday(1),
        },
        summary:
          "Create in STW: “Finish the onboarding copy before the preview freeze” · Giulia Ferri",
      },
    ],
    excerpt:
      "We freeze the copy of the desktop preview tomorrow at 17:00. Anything still open in the onboarding screens needs to land before then.",
    createdAt: at(0, "10:17"),
    ...undecided(),
  },
  // Chiusure per azione e fra thread (0263, 10 dic 2026): tre azioni, la prima
  // CHIUSA DA SOLA (la task nata chiusa, VRD-4) e la card resta con le altre
  // due; sulla terza, una mail della conversazione sulle regole delle
  // prenotazioni sembra dirla fatta («Sembra fatta · mail»): decidono le persone.
  {
    id: "mp-vrd-plans-partial",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.vrdPlans),
    projectId: "prj-vrd",
    actions: [
      {
        fn: "createTask",
        args: { projectId: "prj-vrd", title: "Publish the membership plans page", assigneeId: "p-laura" },
        summary: "Create in VRD: “Publish the membership plans page” · Laura Costa",
      },
      {
        fn: "createTask",
        args: { projectId: "prj-vrd", title: "Add the student discount to the monthly plan", assigneeId: "p-laura" },
        summary: "Create in VRD: “Add the student discount to the monthly plan” · Laura Costa",
      },
      {
        fn: "createRequest",
        args: { projectId: "prj-vrd", title: "Over-65 discount on the monthly plan", description: "Nadia might do the same as for students." },
        summary: "Request in VRD: “Over-65 discount on the monthly plan”",
      },
    ],
    excerpt:
      "The plans are two: monthly at 49 euros and ten classes at 90 euros. Students get 20% off the monthly plan; maybe the same for members over 65.",
    createdAt: at(8, "15:30"),
    ...undecided(),
    autoDone: [{ index: 0, result: { kind: "task", id: "t-vrd-4", code: "VRD-4" }, at: at(7, "10:00") }],
    seemsDoneBy: {
      kind: "mail",
      releaseId: null,
      code: null,
      emailMessageId: MESSAGE_IDS.vrdBooking,
      subject: "Booking rules for the classes",
      actionIndices: [2],
    },
    // Date e fonti (10 dic 2026): aggiornata dall'azione chiusa da sola; la mail che
    // l'ha chiusa è di un altro thread su cui chi guarda non era («Una mail», senza link).
    updatedAt: at(7, "10:00"),
    sources: [
      {
        kind: "email",
        role: "origin",
        at: at(8, "15:05"),
        from: "Nadia Verdi <nadia.verdi@palestraverde.example>",
        subject: "Membership plans and prices",
        threadId: "th-vrd-membership-plans",
        messageId: MESSAGE_IDS.vrdPlans,
        releaseCode: null,
        actionIndices: [],
      },
      { kind: "email", role: "auto_done", at: at(7, "09:50"), from: null, subject: null, threadId: null, messageId: null, releaseCode: null, actionIndices: [0] },
      {
        kind: "email",
        role: "seems_done",
        at: at(7, "11:20"),
        from: "Nadia Verdi <nadia.verdi@palestraverde.example>",
        subject: "Booking rules for the classes",
        threadId: "th-vrd-booking-rules",
        messageId: MESSAGE_IDS.vrdBooking,
        releaseCode: null,
        actionIndices: [2],
      },
    ],
  },
  // Passata al progetto da Giulia: in STW è Contributor, senza `tickets.edit`.
  {
    id: "mp-stw-release-notes-date",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.handed),
    projectId: "prj-stw",
    actions: [
      {
        fn: "updateTask",
        args: { id: "t-stw-11", patch: { dueDate: daysFromToday(7) } },
        summary: "Update STW-11 · due 30 Oct",
      },
    ],
    excerpt:
      "The wording of the release notes is approved on our side. We'd publish them together with the preview on 30 October rather than this week.",
    createdAt: at(3, "14:52"),
    status: "handed",
    decidedById: "p-giulia",
    decidedAt: at(3, "15:30"),
    resultCodes: [],
    error: null,
    handedAt: at(3, "15:30"),
    handedById: "p-giulia",
  },
  // Incerta fra AUD e MKX (Giulia e Matteo sono in entrambi): si sceglie il
  // progetto, poi si conferma la task di quel progetto.
  {
    id: "mp-video-testimonials",
    source: "email",
    sourceId: sourceOf(MESSAGE_IDS.uncertain),
    projectId: "prj-aud",
    summary:
      "Cristina Valli can shoot the customer testimonials on 4 or 5 November and is waiting for the campaign brief before sending the quote.",
    sources: [
      {
        kind: "email",
        role: "origin",
        at: at(1, "15:20"),
        from: "Cristina Valli <cristina@lucevideo.example>",
        subject: "Video testimonials: dates for the shooting",
        threadId: "th-video-testimonials",
        messageId: MESSAGE_IDS.uncertain,
        releaseCode: null,
        actionIndices: [],
      },
    ],
    actions: [
      {
        fn: "chooseProject",
        args: {
          projectIds: ["prj-aud", "prj-mkx"],
          actionsByProject: {
            "prj-aud": [
              {
                fn: "createTask",
                args: {
                  projectId: "prj-aud",
                  title: "Book the customer testimonial shooting (4 or 5 November)",
                  description:
                    "Cristina Valli can shoot the customer testimonials on 4 or 5 November and is waiting for the campaign before sending the quote.",
                },
                summary:
                  "Create in AUD: “Book the customer testimonial shooting (4 or 5 November)”",
              },
            ],
            "prj-mkx": [
              {
                fn: "createTask",
                args: {
                  projectId: "prj-mkx",
                  title: "Book the testimonial video shooting for the product launch",
                  description:
                    "Cristina Valli can shoot the customer testimonials on 4 or 5 November and is waiting for the campaign before sending the quote.",
                },
                summary:
                  "Create in MKX: “Book the testimonial video shooting for the product launch”",
              },
            ],
          },
        },
        summary: "Choose the project: AUD or MKX",
      },
    ],
    excerpt:
      "We can shoot the customer testimonials on 4 or 5 November. Which campaign are they for, the product launch or the spring one?",
    createdAt: at(1, "15:24"),
    ...undecided(),
  },
  // Dalla revisione settimanale di AUD: quattro task, una per Chiara
  // (marketing), che non è nel progetto né era alla riunione.
  {
    id: "mp-aud-weekly-review",
    source: "transcript",
    sourceId: sourceOf(MEETING_MESSAGE_IDS.transcript),
    projectId: "prj-aud",
    actions: [
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Send Sofia the revised go-live plan in writing",
          assigneeId: "p-matteo",
          dueDate: daysFromToday(1),
        },
        summary: "Create in AUD: “Send Sofia the revised go-live plan in writing” · Matteo Conti",
      },
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Share the dialer acceptance checklist with the client",
          assigneeId: "p-laura",
        },
        summary:
          "Create in AUD: “Share the dialer acceptance checklist with the client” · Laura Costa",
      },
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Measure the dashboard load time of the three largest accounts",
          assigneeId: "p-alessia",
        },
        summary:
          "Create in AUD: “Measure the dashboard load time of the three largest accounts” · Alessia Neri",
      },
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Visuals for the launch announcement",
          assigneeId: "p-chiara",
        },
        summary: "Create in AUD: “Visuals for the launch announcement” · Chiara Lombardi",
      },
    ],
    excerpt:
      "The client accepts the go-live plan but wants it in writing by Friday. The dialer is ready for acceptance testing; the slow dashboard of large accounts needs measuring; the launch announcement needs visuals.",
    createdAt: at(1, "16:45"),
    ...undecided(),
  },
  // La revisione della settimana scorsa: Matteo ha confermato le due task
  // (AUD-7, ora in ritardo, e AUD-8). La scheda di preparazione le mostra
  // fra le «riunioni precedenti».
  {
    id: "mp-aud-weekly-review-1015",
    source: "transcript",
    sourceId: sourceOf(MEETING_MESSAGE_IDS.transcriptLastWeek),
    projectId: "prj-aud",
    actions: [
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Write the help pages for the dialer",
          assigneeId: "p-alessia",
          dueDate: daysFromToday(-2),
        },
        summary: "Create in AUD: “Write the help pages for the dialer” · Alessia Neri",
      },
      {
        fn: "createTask",
        args: {
          projectId: "prj-aud",
          title: "Launch announcement for existing customers",
          assigneeId: "p-elena",
        },
        summary: "Create in AUD: “Launch announcement for existing customers” · Elena Moretti",
      },
    ],
    excerpt:
      "The dialer needs help pages before the client starts testing, due Wednesday 21. The launch announcement to existing customers is planned for mid-November.",
    createdAt: at(8, "16:45"),
    status: "confirmed",
    decidedById: "p-matteo",
    // Le due task nascono all'ora della conferma (`createdHour: 17` nel seme delle task).
    decidedAt: at(8, "17:00"),
    resultCodes: ["AUD-7", "AUD-8"],
    error: null,
    handedAt: null,
    handedById: null,
  },
];
