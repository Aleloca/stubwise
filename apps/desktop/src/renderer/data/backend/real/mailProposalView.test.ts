import { mailProposalSchema } from "@stubwise/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { session } from "./client";
import { ME_ID, PROJECT_ID } from "./fakeServer";
import { proposalViewOf } from "./mailProposalView";

// Una proposta della F2 (`MailProposal` di `@stubwise/shared`, la rotta
// `/api/me/mail/proposals`) come la legge la Posta del prototipo: le azioni coi
// nomi e gli argomenti del prototipo, i permessi e la condivisione detti dal
// server, l'origine per «Da decidere».

const ACC = "aaaaaaaa-1111-4111-8111-111111111111";
const M1 = "dddddddd-1111-4111-8111-111111111111";
const P1 = "cccccccc-1111-4111-8111-111111111111";
const T1 = "77777777-1111-4111-8111-111111111111";
const BOB = "88888888-1111-4111-8111-111111111111";
const CARLA = "88888888-2222-4222-8222-222222222222";

const proposal = (over: Record<string, unknown> = {}) =>
  mailProposalSchema.parse({
    id: P1,
    messageId: M1,
    projectId: PROJECT_ID,
    status: "open",
    createdAt: "2026-11-12T08:05:00.000Z",
    excerpt: "Ecco il preventivo.",
    actions: [
      {
        type: "create_task",
        args: {
          title: "Export CSV",
          description: "Per Rossi",
          assigneeId: BOB,
          dueDate: "2026-11-20",
        },
        label: "Crea la task «Export CSV»",
      },
      {
        type: "create_backlog_item",
        args: { title: "Preventivo", description: "" },
        label: "Crea la richiesta «Preventivo»",
      },
      {
        type: "update_ticket",
        args: { ticketId: T1, patch: { dueDate: "2026-11-21" } },
        label: "Sposta la scadenza",
      },
      {
        type: "comment_ticket",
        args: { ticketId: T1, body: "Il cliente conferma" },
        label: "Commenta",
      },
      {
        type: "create_milestone",
        args: { name: "Consegna", dueDate: "2026-11-30" },
        label: "Traguardo",
      },
      { type: "record_decision", args: { ticketId: T1 }, label: "Registra la decisione" },
    ],
    canConfirm: true,
    canHand: false,
    canReassign: true,
    outsiders: [{ userId: BOB, name: "Bob" }],
    sharedWith: [{ userId: CARLA, name: "Carla" }],
    origin: {
      threadId: "t-1",
      accountId: ACC,
      from: "Bob Rossi <bob@client.test>",
      subject: "Preventivo",
    },
    ...over,
  });

beforeEach(() => {
  session.personId = ME_ID;
});
afterEach(() => {
  session.personId = null;
});

describe("una proposta della F2 nella Posta", () => {
  it("le azioni coi nomi e gli argomenti del prototipo, e la frase del server", () => {
    const v = proposalViewOf(proposal());
    expect(v.proposal.actions).toEqual([
      {
        fn: "createTask",
        args: {
          title: "Export CSV",
          description: "Per Rossi",
          assigneeId: BOB,
          dueDate: "2026-11-20",
        },
        summary: "Crea la task «Export CSV»",
      },
      {
        fn: "createRequest",
        args: { title: "Preventivo", description: "" },
        summary: "Crea la richiesta «Preventivo»",
      },
      {
        fn: "updateTask",
        args: { id: T1, patch: { dueDate: "2026-11-21" } },
        summary: "Sposta la scadenza",
      },
      { fn: "addComment", args: { taskId: T1, body: "Il cliente conferma" }, summary: "Commenta" },
      {
        fn: "createMilestone",
        args: { name: "Consegna", dueDate: "2026-11-30" },
        summary: "Traguardo",
      },
      { fn: "recordDecision", args: { taskId: T1 }, summary: "Registra la decisione" },
    ]);
  });

  it("la proposta: il messaggio d'origine, l'estratto, lo stato", () => {
    expect(proposalViewOf(proposal()).proposal).toMatchObject({
      id: P1,
      source: "email",
      sourceId: M1,
      projectId: PROJECT_ID,
      excerpt: "Ecco il preventivo.",
      createdAt: "2026-11-12T08:05:00.000Z",
      status: "open",
      decidedById: null,
      decidedAt: null,
      resultCodes: [],
      error: null,
      handedAt: null,
      handedById: null,
    });
  });

  it("i permessi, gli incaricati fuori dal progetto e chi la condivide li dice il server", () => {
    expect(proposalViewOf(proposal())).toMatchObject({
      canConfirm: true,
      canHand: false,
      canReassign: true,
      outsiders: [{ personId: BOB, name: "Bob" }],
      sharedWith: [{ personId: CARLA, name: "Carla" }],
      decidedBy: null,
    });
  });

  it("l'origine per «Da decidere»: la conversazione della mia casella; senza messaggio nella mia casella, nessuna", () => {
    expect(proposalViewOf(proposal()).origin).toEqual({
      kind: "email",
      threadId: `${ACC}_t-1`,
      from: "Bob Rossi <bob@client.test>",
      subject: "Preventivo",
    });
    expect(proposalViewOf(proposal({ origin: null })).origin).toBeNull();
  });

  it("decisa: chi e quando, le azioni confermate in parte, i codici nati; passata: da chi", () => {
    const v = proposalViewOf(
      proposal({
        status: "confirmed",
        decidedBy: { userId: CARLA, name: "Carla" },
        decidedAt: "2026-11-12T09:00:00.000Z",
        confirmedIndices: [0, 4],
        results: [
          { kind: "task", id: "x", code: "AUD-12" },
          { kind: "milestone", id: "y", code: null },
        ],
        handedAt: "2026-11-12T08:30:00.000Z",
        handedBy: { userId: BOB, name: "Bob" },
      }),
    );
    expect(v.proposal).toMatchObject({
      status: "confirmed",
      decidedById: CARLA,
      decidedAt: "2026-11-12T09:00:00.000Z",
      confirmedActions: [0, 4],
      resultCodes: ["AUD-12"],
      handedAt: "2026-11-12T08:30:00.000Z",
      handedById: BOB,
    });
    expect(v.decidedBy).toEqual({ personId: CARLA, name: "Carla" });
  });

  it("confermata per intero: nessuna conferma parziale", () => {
    const v = proposalViewOf(proposal({ status: "confirmed", confirmedIndices: [] }));
    expect(v.proposal.confirmedActions).toBeUndefined();
  });

  it("«Quale progetto?»: i progetti fra cui scegliere", () => {
    const other = "22222222-9999-4999-8999-999999999999";
    const v = proposalViewOf(
      proposal({
        actions: [
          {
            type: "choose_project",
            args: { projectIds: [PROJECT_ID, other] },
            label: "Quale progetto?",
          },
        ],
        canConfirm: false,
        canReassign: false,
      }),
    );
    expect(v.proposal.actions).toEqual([
      {
        fn: "chooseProject",
        args: { projectIds: [PROJECT_ID, other] },
        summary: "Quale progetto?",
      },
    ]);
  });

  it("il riassunto della classificazione arriva com'è; un server di prima (senza il campo, la web non parsa) o un riassunto vuoto: nessuno (10 dic 2026)", () => {
    expect(proposalViewOf(proposal({ summary: "Chiedono i dati dei lead." })).proposal.summary).toBe("Chiedono i dati dei lead.");
    const old = proposal();
    delete (old as Record<string, unknown>).summary;
    expect(proposalViewOf(old).proposal.summary).toBeUndefined();
    expect(proposalViewOf(proposal({ summary: "  " })).proposal.summary).toBeUndefined();
    expect(proposalViewOf(proposal({ summary: null })).proposal.summary).toBeUndefined();
  });

  it("se i campi si possono modificare lo dice il server (`editable`); di default no", () => {
    expect(proposalViewOf(proposal({ editable: true })).editable).toBe(true);
    expect(proposalViewOf(proposal()).editable).toBe(false);
  });
});

describe('F3b: le proposte del calendario nella stessa lista (`kind: "calendar"`)', () => {
  const EVENT = "eeeeeeee-1111-4111-8111-111111111111";
  // La forma del task 7 di 72: `messageId` null, l'origine in `calendarOrigin`
  // (`origin` resta quella dell'email, qui null); hand e reassign non ci sono.
  const calendarProposal = (over: Record<string, unknown> = {}) =>
    proposal({
      kind: "calendar",
      messageId: null,
      origin: null,
      canHand: false,
      canReassign: false,
      calendarOrigin: {
        eventId: EVENT,
        title: "Board trimestrale",
        startsAt: "2026-11-20T09:00:00.000Z",
        allDay: false,
      },
      actions: [
        {
          type: "create_milestone",
          args: { projectId: PROJECT_ID, name: "Board trimestrale", dueDate: "2026-11-20" },
          label: "Traguardo «Board trimestrale»",
        },
        { type: "acknowledge_reminder", args: {}, label: "Visto" },
      ],
      ...over,
    });

  it("viene dall'evento, non da un messaggio: la sorgente e l'origine del calendario", () => {
    const v = proposalViewOf(calendarProposal());
    expect(v.proposal).toMatchObject({ source: "calendar", sourceId: EVENT });
    expect(v.origin).toEqual({
      kind: "calendar",
      eventId: EVENT,
      title: "Board trimestrale",
      startsAt: "2026-11-20T09:00:00.000Z",
      allDay: false,
    });
    expect([v.canHand, v.canReassign]).toEqual([false, false]);
  });

  it("le azioni del calendario coi nomi del prototipo: il traguardo e il promemoria «Visto»", () => {
    expect(proposalViewOf(calendarProposal()).proposal.actions.map((a) => a.fn)).toEqual([
      "createMilestone",
      "acknowledgeReminder",
    ]);
  });

  it("senza l'origine (un evento che non vedo più): sorgente calendario, nessuna riga d'origine", () => {
    const v = proposalViewOf(calendarProposal({ calendarOrigin: null }));
    expect(v.proposal.source).toBe("calendar");
    expect(v.origin).toBeNull();
  });

  it("un server di prima (senza `kind`): è della posta, come sempre", () => {
    const v = proposalViewOf(proposal());
    expect(v.proposal).toMatchObject({ source: "email", sourceId: M1 });
    expect(v.origin).toMatchObject({ kind: "email" });
  });
});

describe('F5: le proposte di una riunione registrata (`kind: "meeting"`)', () => {
  const EVENT = "eeeeeeee-2222-4222-8222-222222222222";
  // La forma della bozza del piano della F5: `meetingOrigin` a parte (come
  // `calendarOrigin`), il messaggio è l'email di Gemini. Finché lo schema non
  // le porta, sopra una proposta parsata.
  const meetingProposal = (over: Record<string, unknown> = {}) =>
    ({
      ...proposal({ origin: null }),
      kind: "meeting",
      meetingOrigin: {
        eventId: EVENT,
        accountId: ACC,
        threadId: "t-9",
        title: "Weekly review",
        at: "2026-11-11T16:30:00.000Z",
      },
      ...over,
    }) as never;

  it("vengono dalla trascrizione: la sorgente del prototipo e la riga d'origine della riunione", () => {
    const v = proposalViewOf(meetingProposal());
    expect(v.proposal).toMatchObject({ source: "transcript", sourceId: M1 });
    expect(v.origin).toEqual({
      kind: "meeting",
      eventId: EVENT,
      threadId: `${ACC}_t-9`,
      title: "Weekly review",
      at: "2026-11-11T16:30:00.000Z",
    });
  });

  it("un invitato che non ha ricevuto l'email la decide se il server lo dice (`canConfirm`, decisione M)", () => {
    expect(proposalViewOf(meetingProposal({ canConfirm: true })).canConfirm).toBe(true);
  });

  it("senza l'evento collegato: l'origine ha `eventId` null", () => {
    expect(
      proposalViewOf(
        meetingProposal({
          meetingOrigin: {
            eventId: null,
            accountId: ACC,
            threadId: "t-9",
            title: "Notes",
            at: "2026-11-11T16:30:00.000Z",
          },
        }),
      ).origin,
    ).toMatchObject({
      kind: "meeting",
      eventId: null,
    });
  });
});

describe("F5a: l'origine della riunione per chi guarda (forme di 72, Q-A = a)", () => {
  const NOTE = "99999999-1111-4111-8111-111111111111";
  const withOrigin = (meetingOrigin: Record<string, unknown>) =>
    ({ ...proposal({ origin: null }), kind: "meeting", meetingOrigin }) as never;

  it("chi ha l'email: la sua conversazione e la riunione", () => {
    expect(
      proposalViewOf(
        withOrigin({ noteId: NOTE, eventId: null, accountId: ACC, threadId: "t-9", title: "Review", at: "2026-11-11T16:30:00.000Z" }),
      ).origin,
    ).toEqual({
      kind: "meeting",
      noteId: NOTE,
      eventId: null,
      threadId: `${ACC}_t-9`,
      title: "Review",
      at: "2026-11-11T16:30:00.000Z",
    });
  });

  it("l'invitato senza copia: nessuna conversazione (`threadId` null), resta la riunione", () => {
    expect(
      proposalViewOf(
        withOrigin({ noteId: NOTE, eventId: null, accountId: null, threadId: null, title: "Review", at: "2026-11-11T16:30:00.000Z" }),
      ).origin,
    ).toMatchObject({ kind: "meeting", noteId: NOTE, threadId: null });
  });
});

describe("chiusure fra thread e per azione (0263): `seemsDoneBy` e `autoDone`, letti con difesa", () => {
  const MAIL = "eeeeeeee-1111-4111-8111-111111111111";
  const REL = "ffffffff-1111-4111-8111-111111111111";
  const TASK = "99999999-1111-4111-8111-111111111111";

  it("una mail incerta su un'azione e un'azione chiusa da sola arrivano come le manda il server", () => {
    const view = proposalViewOf(
      proposal({
        seemsDoneBy: { kind: "mail", releaseId: null, code: null, emailMessageId: MAIL, subject: "Re: mail al publisher", actionIndices: [1] },
        autoDone: [{ index: 0, result: { kind: "task", id: TASK, code: "MEE-41" }, at: "2026-12-09T10:00:00.000Z" }],
      }),
    );
    expect(view.proposal.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId: MAIL, subject: "Re: mail al publisher", actionIndices: [1] });
    expect(view.proposal.autoDone).toEqual([{ index: 0, result: { kind: "task", id: TASK, code: "MEE-41" }, at: "2026-12-09T10:00:00.000Z" }]);
  });

  it("la build web non parsa: la forma di prima (`{ releaseId, code }`) è un rilascio sulla proposta intera", () => {
    const raw = { ...proposal(), seemsDoneBy: { releaseId: REL, code: "MEE-V3" } } as unknown as Parameters<typeof proposalViewOf>[0];
    expect(proposalViewOf(raw).proposal.seemsDoneBy).toEqual({ kind: "release", releaseId: REL, code: "MEE-V3", emailMessageId: null, subject: null, actionIndices: [] });
  });

  it("un server di prima (senza i campi) e campi storti: niente `seemsDoneBy`, niente `autoDone`; una mail senza oggetto resta", () => {
    const old = { ...proposal() } as Record<string, unknown>;
    delete old.seemsDoneBy;
    delete old.autoDone;
    const view = proposalViewOf(old as unknown as Parameters<typeof proposalViewOf>[0]);
    expect(view.proposal.seemsDoneBy).toBeUndefined();
    expect(view.proposal.autoDone).toBeUndefined();
    const broken = { ...proposal(), seemsDoneBy: { kind: "mail" }, autoDone: [{ index: "0", at: "x" }, null, { index: 2, at: "2026-12-09T10:00:00.000Z", result: { kind: 5 } }] };
    const v2 = proposalViewOf(broken as unknown as Parameters<typeof proposalViewOf>[0]);
    // Una mail senza id né oggetto è legittima: chi guarda non è fra gli indirizzi della mail.
    expect(v2.proposal.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId: null, subject: null, actionIndices: [] });
    expect(v2.proposal.autoDone).toEqual([{ index: 2, result: null, at: "2026-12-09T10:00:00.000Z" }]);
  });
});

describe("date e fonti (10 dic 2026), lette con difesa", () => {
  const ACCOUNT = "abababab-1111-4111-8111-111111111111";
  const MSG = "cdcdcdcd-1111-4111-8111-111111111111";
  const REL = "efefefef-1111-4111-8111-111111111111";

  it("`updatedAt` e le fonti arrivano come le manda il server, il thread come chiave della Posta", () => {
    const view = proposalViewOf(
      proposal({
        updatedAt: "2026-12-03T11:05:00.000Z",
        chainCreatedAt: "2026-11-30T08:00:00.000Z",
        sources: [
          { kind: "email", role: "origin", at: "2026-12-01T09:00:00.000Z", from: "Elena <e@x.it>", subject: "Richiesta", thread: { accountId: ACCOUNT, threadId: "t1" }, messageId: MSG, releaseId: null, releaseCode: null, actionIndices: [] },
          { kind: "email", role: "auto_done", at: "2026-12-03T11:00:00.000Z", from: null, subject: null, thread: null, messageId: null, releaseId: null, releaseCode: null, actionIndices: [1] },
          { kind: "release", role: "seems_done", at: "2026-12-05T08:00:00.000Z", from: null, subject: null, thread: null, messageId: null, releaseId: REL, releaseCode: "MEE-V1", actionIndices: [0] },
        ],
      }),
    );
    expect(view.proposal.updatedAt).toBe("2026-12-03T11:05:00.000Z");
    expect(view.proposal.chainCreatedAt).toBe("2026-11-30T08:00:00.000Z");
    expect(view.proposal.sources).toEqual([
      { kind: "email", role: "origin", at: "2026-12-01T09:00:00.000Z", from: "Elena <e@x.it>", subject: "Richiesta", threadId: `${ACCOUNT}_t1`, messageId: MSG, releaseCode: null, actionIndices: [] },
      { kind: "email", role: "auto_done", at: "2026-12-03T11:00:00.000Z", from: null, subject: null, threadId: null, messageId: null, releaseCode: null, actionIndices: [1] },
      { kind: "release", role: "seems_done", at: "2026-12-05T08:00:00.000Z", from: null, subject: null, threadId: null, messageId: null, releaseCode: "MEE-V1", actionIndices: [0] },
    ]);
  });

  it("un server di prima (senza i campi): niente `updatedAt` né fonti; un ruolo ignoto o una fonte storta si saltano, un id senza thread non apre niente", () => {
    const old = { ...proposal() } as Record<string, unknown>;
    delete old.updatedAt;
    delete old.sources;
    delete old.chainCreatedAt;
    const view = proposalViewOf(old as unknown as Parameters<typeof proposalViewOf>[0]);
    expect(view.proposal.updatedAt).toBeUndefined();
    expect(view.proposal.chainCreatedAt).toBeUndefined();
    expect(view.proposal.sources).toBeUndefined();
    const broken = { ...proposal(), sources: [null, { role: "nuovo_ruolo" }, { role: "origin", messageId: MSG, thread: { accountId: 5 } }] };
    const v2 = proposalViewOf(broken as unknown as Parameters<typeof proposalViewOf>[0]);
    expect(v2.proposal.sources).toEqual([{ kind: "email", role: "origin", at: null, from: null, subject: null, threadId: null, messageId: null, releaseCode: null, actionIndices: [] }]);
  });
});
