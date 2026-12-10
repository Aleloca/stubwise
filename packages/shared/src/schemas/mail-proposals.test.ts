import { describe, expect, it } from "vitest";
import { readerSchema, UNKNOWN } from "../reader.js";
import { mailThreadItemSchema, mailThreadMessageSchema } from "./google.js";
import { mailProposalDecisionSchema, mailProposalListSchema, mailProposalSchema } from "./mail-proposals.js";

/**
 * Area 6, F2: i campi nuovi della Posta (importanza, scadenza, progetti per
 * id, stato della classificazione) e la proposta condivisa. Additivi: una
 * risposta di un server di prima, SENZA i campi, si legge coi default.
 */

const OLD_THREAD = {
  threadId: "t1",
  accountId: "11111111-1111-4111-8111-111111111111",
  accountEmail: "a@acme.com",
  lastFrom: "c@x.it",
  lastReceivedAt: "2026-11-12T10:00:00.000Z",
};

describe("righe e messaggi della Posta (F2)", () => {
  it("una riga di un server di prima si legge coi default nuovi", () => {
    expect(readerSchema(mailThreadItemSchema).parse(OLD_THREAD)).toMatchObject({
      importance: null,
      dueDate: null,
      analysing: false,
      failed: false,
      projectIds: [],
      snippet: "",
    });
  });

  it("un'importanza che il client non conosce diventa UNKNOWN, non un errore", () => {
    const row = readerSchema(mailThreadItemSchema).parse({ ...OLD_THREAD, importance: "critical" });
    expect(row.importance).toBe(UNKNOWN);
  });

  it("un messaggio senza `classification` si legge come `off`", () => {
    const message = readerSchema(mailThreadMessageSchema).parse({
      id: "22222222-2222-4222-8222-222222222222",
      from: "c@x.it",
      receivedAt: "2026-11-12T10:00:00.000Z",
    });
    expect(message.classification).toEqual({ state: "off", projectIds: [], importance: null, dueDate: null, uncertainProjectIds: [] });
  });
});

const PROPOSAL = {
  id: "33333333-3333-4333-8333-333333333333",
  messageId: "22222222-2222-4222-8222-222222222222",
  projectId: "44444444-4444-4444-8444-444444444444",
  status: "open",
  createdAt: "2026-11-12T10:00:00.000Z",
  actions: [{ type: "create_task", args: { title: "Export", description: "", assigneeId: null, dueDate: null }, label: "Crea la task" }],
};

describe("la proposta condivisa (F2)", () => {
  it("una proposta coi soli campi necessari si legge coi default", () => {
    const p = readerSchema(mailProposalSchema).parse(PROPOSAL);
    expect(p).toMatchObject({
      excerpt: "",
      canConfirm: false,
      canHand: false,
      canReassign: false,
      editable: false,
      blockedIndices: [],
      outsiders: [],
      decidedBy: null,
      decidedAt: null,
      confirmedIndices: [],
      results: [],
      error: null,
      handedAt: null,
      handedBy: null,
      sharedWith: [],
      origin: null,
    });
  });

  it("uno stato o un tipo d'azione nuovi diventano UNKNOWN", () => {
    const p = readerSchema(mailProposalSchema).parse({ ...PROPOSAL, status: "archived", actions: [{ type: "send_email", args: {}, label: "x" }] });
    expect(p.status).toBe(UNKNOWN);
    expect(p.actions[0]!.type).toBe(UNKNOWN);
  });

  it("l'elenco", () => {
    expect(readerSchema(mailProposalListSchema).parse({ items: [PROPOSAL] }).items).toHaveLength(1);
  });
});

describe("F5a: le risposte SENZA i campi delle riunioni restano parsabili coi default", () => {
  it("un messaggio di prima è un'email senza riunione; una proposta di prima non ha meetingOrigin", () => {
    const message = readerSchema(mailThreadMessageSchema).parse({ id: "11111111-1111-4111-8111-111111111111", from: "a@x.it", receivedAt: "2026-11-13T09:00:00.000Z" });
    expect(message).toMatchObject({ kind: "email", meeting: null });
    const proposal = readerSchema(mailProposalSchema).parse({ id: "11111111-1111-4111-8111-111111111111", projectId: "22222222-2222-4222-8222-222222222222", status: "open", createdAt: "2026-11-13T09:00:00.000Z" });
    expect(proposal).toMatchObject({ kind: "email", meetingOrigin: null });
  });

  it("una proposta di prima (10 dic 2026) non ha il riassunto: `summary` è null; con il campo, com'è", () => {
    const base = { id: "11111111-1111-4111-8111-111111111111", projectId: "22222222-2222-4222-8222-222222222222", status: "open", createdAt: "2026-11-13T09:00:00.000Z" };
    expect(readerSchema(mailProposalSchema).parse(base).summary).toBeNull();
    expect(readerSchema(mailProposalSchema).parse({ ...base, summary: "Chiedono i dati." }).summary).toBe("Chiedono i dati.");
  });

  it("un kind di proposta sconosciuto si apre, non rompe la lista", () => {
    const proposal = readerSchema(mailProposalSchema).parse({ id: "11111111-1111-4111-8111-111111111111", projectId: "22222222-2222-4222-8222-222222222222", status: "open", createdAt: "2026-11-13T09:00:00.000Z", kind: "futuro" });
    expect(proposal.kind).toBe(UNKNOWN);
  });
});

describe("F5a, review del renderer: `MeetingSummary.email.accountId`", () => {
  it("un riassunto di prima (senza accountId sull'email) resta parsabile, con null", async () => {
    const { meetingSummarySchema } = await import("./google.js");
    const old = readerSchema(meetingSummarySchema).parse({ noteId: "11111111-1111-4111-8111-111111111111", doc: "ready", email: { threadId: "t1", messageId: "22222222-2222-4222-8222-222222222222", at: "2026-11-13T09:00:00.000Z" } });
    expect(old.email).toMatchObject({ threadId: "t1", accountId: null });
  });
});

describe("«Già fatta» (1 dic 2026): i campi nuovi sono additivi", () => {
  it("una proposta di un server di prima, senza `alreadyDone` né `canAlreadyDone`, si legge con falso", () => {
    const p = readerSchema(mailProposalSchema).parse(PROPOSAL);
    expect(p.alreadyDone).toBe(false);
    expect(p.canAlreadyDone).toBe(false);
  });

  it("una proposta di un server di prima, senza `closedByMessage`, si legge con falso; con il campo, vero", () => {
    expect(readerSchema(mailProposalSchema).parse(PROPOSAL).closedByMessage).toBe(false);
    expect(readerSchema(mailProposalSchema).parse({ ...PROPOSAL, status: "confirmed", alreadyDone: true, closedByMessage: true }).closedByMessage).toBe(true);
  });

  it("chiusure fra thread e per azione (0263): senza `autoDone` né `seemsDoneBy`, i default", () => {
    const p = readerSchema(mailProposalSchema).parse(PROPOSAL);
    expect(p.autoDone).toEqual([]);
    expect(p.seemsDoneBy).toBeNull();
  });

  it("un `seemsDoneBy` di forma vecchia ({ releaseId, code }) è un rilascio sulla proposta intera", () => {
    const releaseId = "22222222-2222-4222-8222-222222222222";
    const p = readerSchema(mailProposalSchema).parse({ ...PROPOSAL, seemsDoneBy: { releaseId, code: "AUD-V3" } });
    expect(p.seemsDoneBy).toEqual({ kind: "release", releaseId, code: "AUD-V3", emailMessageId: null, subject: null, actionIndices: [] });
  });

  it("un `seemsDoneBy` da una mail su un'azione, e le azioni chiuse da sole, arrivano", () => {
    const emailMessageId = "33333333-3333-4333-8333-333333333333";
    const p = readerSchema(mailProposalSchema).parse({
      ...PROPOSAL,
      seemsDoneBy: { kind: "mail", emailMessageId, subject: "Re: incontro", actionIndices: [2] },
      autoDone: [{ index: 0, result: { kind: "task", id: "t1", code: "MEE-41" }, at: "2026-12-03T16:28:00.000Z" }, { index: 1, result: null, at: "2026-12-03T16:28:00.000Z" }],
    });
    expect(p.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId, subject: "Re: incontro", actionIndices: [2] });
    expect(p.autoDone).toEqual([
      { index: 0, result: { kind: "task", id: "t1", code: "MEE-41" }, at: "2026-12-03T16:28:00.000Z" },
      { index: 1, result: null, at: "2026-12-03T16:28:00.000Z" },
    ]);
  });

  it("un esito di decisione di un server di prima, senza `alreadyDone`, si legge con falso", () => {
    expect(readerSchema(mailProposalDecisionSchema).parse({ status: "confirmed" }).alreadyDone).toBe(false);
  });

  it("i campi, quando ci sono, arrivano", () => {
    const p = readerSchema(mailProposalSchema).parse({ ...PROPOSAL, status: "confirmed", alreadyDone: true, canAlreadyDone: false });
    expect(p).toMatchObject({ status: "confirmed", alreadyDone: true });
  });
});
