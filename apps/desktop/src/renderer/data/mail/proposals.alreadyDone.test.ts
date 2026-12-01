import { afterEach, beforeEach, describe, expect, it } from "vitest";
import i18n from "../../i18n";
import { mail, resetApi, setLatency } from "../api";
import { MAIL_CASES } from "../seed/mail";
import { setSessionPersonId } from "../session";
import { now, state } from "../store";
import type { MailProposal, ProposedAction } from "../types";
import { grantProjectRole } from "../viewer";
import { calendarParticipants } from "./visibility";

// «Già fatta» (1 dic 2026, `docs/plans/2026-12-01-gia-fatta.md`): la conferma
// con i risultati nati già chiusi. Le regole della conferma (permessi, indici,
// il primo che decide chiude per tutti) più lo stato finale di ciò che nasce,
// l'esito distinto e la riga del registro da template — come il server.

const as = (personId: string) => setSessionPersonId(personId);
const AUD = "prj-aud";
const SHARED = "mp-aud-billing-vat"; // Giulia e Matteo, Laura in cc: createTask
const REVIEW = "mp-aud-weekly-review"; // 4 createTask, l'ultima per Chiara (fuori da AUD)
const VAT_TASK = "Add the VAT number column to the billing export";

const proposal = (id: string): MailProposal => state.mailProposals.find((p) => p.id === id)!;
const message = (id: string) => state.mailMessages.find((m) => m.id === id)!;
const tasksTitled = (title: string) => state.tasks.filter((t) => t.title === title);
const familyOf = (statusId: string) => state.statuses.find((s) => s.id === statusId)?.family;
const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
};

function addProposal(actions: ProposedAction[], extra: Partial<MailProposal> = {}): string {
  const id = `mp-done-${state.mailProposals.length}`;
  state.mailProposals.push({
    id,
    source: "email",
    sourceId: message(MAIL_CASES.shared).messageId,
    projectId: AUD,
    actions,
    excerpt: "Already sorted on our side.",
    createdAt: "2026-10-25T10:00:00Z",
    status: "open",
    decidedById: null,
    decidedAt: null,
    resultCodes: [],
    error: null,
    handedAt: null,
    handedById: null,
    ...extra,
  });
  return id;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  as("p-matteo");
});

describe("«Già fatta» sulle proposte della posta (prototipo)", () => {
  it("la task nasce chiusa, la proposta è confermata «già fatta», il registro ha la riga da template", async () => {
    expect(await mail.getMailProposal(SHARED)).toMatchObject({ canConfirm: true, canAlreadyDone: true });
    const before = state.decisionLog.length;
    const out = await mail.alreadyDoneMailProposal(SHARED);
    expect(out).toMatchObject({ status: "confirmed" });

    const [task] = tasksTitled(VAT_TASK);
    expect(familyOf(task!.statusId)).toBe("closed");
    expect(task!.closedAt).not.toBeNull();
    expect(proposal(SHARED)).toMatchObject({ status: "confirmed", alreadyDone: true, decidedById: "p-matteo" });
    expect(await mail.getMailProposal(SHARED)).toMatchObject({ canConfirm: false, canAlreadyDone: false });

    expect(state.decisionLog).toHaveLength(before + 1);
    const entry = state.decisionLog.at(-1)!;
    expect(entry).toMatchObject({
      projectId: AUD,
      source: "email",
      decidedById: "p-matteo",
      title: i18n.t("claude.decisionLog.alreadyDoneTitle", { subject: message(MAIL_CASES.shared).subject }),
      decision: i18n.t("claude.decisionLog.alreadyDoneDecision", { codes: task!.code }),
    });
    // Il primo che decide chiude per tutti.
    expect(await errorOf(mail.confirmMailProposal(SHARED))).toMatchObject({ message: "already_handled" });
  });

  it("NEGATIVO: senza il permesso dell'azione forbidden, nessun bottone, niente nato né cambiato", async () => {
    as("p-giulia");
    grantProjectRole("p-giulia", AUD, "viewer");
    expect(await mail.getMailProposal(SHARED)).toMatchObject({ canConfirm: false, canAlreadyDone: false });
    const before = state.decisionLog.length;
    expect(await errorOf(mail.alreadyDoneMailProposal(SHARED))).toMatchObject({ message: "forbidden" });
    expect(tasksTitled(VAT_TASK)).toHaveLength(0);
    expect(proposal(SHARED).status).toBe("open");
    expect(state.decisionLog).toHaveLength(before);
  });

  it("con gli indici: solo le azioni scelte; un incaricato fuori dal progetto è `invalid: assignee`", async () => {
    expect(await errorOf(mail.alreadyDoneMailProposal(REVIEW))).toMatchObject({ message: "invalid: assignee" });
    expect(proposal(REVIEW).status).toBe("open");
    await mail.alreadyDoneMailProposal(REVIEW, { actionIndexes: [0] });
    expect(proposal(REVIEW)).toMatchObject({ status: "confirmed", alreadyDone: true, confirmedActions: [0] });
    expect(tasksTitled("Visuals for the launch announcement")).toHaveLength(0);
  });

  it("la richiesta nasce archiviata e il traguardo completato", async () => {
    const id = addProposal([
      { fn: "createRequest", args: { projectId: AUD, title: "Export to PDF" }, summary: "Request" },
      { fn: "createMilestone", args: { projectId: AUD, name: "Billing close", dueDate: "2026-10-26" }, summary: "Milestone" },
    ]);
    await mail.alreadyDoneMailProposal(id);
    expect(state.requests.find((r) => r.title === "Export to PDF")?.status).toBe("archived");
    expect(state.milestones.find((m) => m.name === "Billing close")?.closed).toBe(true);
  });

  it("NEGATIVO: la richiesta «già fatta» nasce archiviata e chiede `backlog.edit` — chi ha solo `backlog.create` conferma ma non segna", async () => {
    as("p-giulia");
    grantProjectRole("p-giulia", AUD, "contributor");
    const id = addProposal([{ fn: "createRequest", args: { projectId: AUD, title: "Export to CSV" }, summary: "Request" }]);
    expect(await mail.getMailProposal(id)).toMatchObject({ canConfirm: true, canAlreadyDone: false });
    expect(await errorOf(mail.alreadyDoneMailProposal(id))).toMatchObject({ message: "forbidden" });
    expect(state.requests.filter((r) => r.title === "Export to CSV")).toHaveLength(0);
    expect(proposal(id).status).toBe("open");
    grantProjectRole("p-giulia", AUD, "developer");
    expect(await mail.getMailProposal(id)).toMatchObject({ canAlreadyDone: true });
  });

  it("un traguardo con lo stesso nome che c'è già non si tocca né si duplica: successo, come `milestone_exists` sul server", async () => {
    // Revisione della PR #172, M5: il traguardo di qualcun altro, aperto per
    // buone ragioni, non si tocca; e il nome è unico nel progetto, quindi non
    // nasce un doppione (sul server `createMilestone` risponde `milestone_exists`,
    // e la decisione lo legge come un successo).
    state.milestones.push({ id: "ms-existing", projectId: AUD, name: "Billing close", description: "", dueDate: null, closed: false });
    const id = addProposal([{ fn: "createMilestone", args: { projectId: AUD, name: "Billing close", dueDate: "2026-10-26" }, summary: "Milestone" }]);
    expect(await mail.alreadyDoneMailProposal(id)).toMatchObject({ status: "confirmed" });
    expect(state.milestones.filter((m) => m.name === "Billing close")).toEqual([
      expect.objectContaining({ id: "ms-existing", closed: false }),
    ]);
    expect(proposal(id)).toMatchObject({ status: "confirmed", alreadyDone: true });
  });

  it("anche la conferma: un traguardo col nome di uno che c'è già è un successo senza doppione", async () => {
    state.milestones.push({ id: "ms-existing", projectId: AUD, name: "Billing close", description: "", dueDate: null, closed: false });
    const id = addProposal([
      { fn: "createMilestone", args: { projectId: AUD, name: "Billing close", dueDate: "2026-10-26" }, summary: "Milestone" },
      { fn: "createMilestone", args: { projectId: AUD, name: "Billing open", dueDate: null }, summary: "Milestone" },
    ]);
    expect(await mail.confirmMailProposal(id)).toMatchObject({ status: "confirmed" });
    expect(state.milestones.filter((m) => m.name === "Billing close").map((m) => m.id)).toEqual(["ms-existing"]);
    expect(state.milestones.filter((m) => m.name === "Billing open")).toHaveLength(1);
  });

  it("la conferma resta la conferma: la task nasce aperta e la proposta non è «già fatta»", async () => {
    await mail.confirmMailProposal(SHARED);
    expect(familyOf(tasksTitled(VAT_TASK)[0]!.statusId)).not.toBe("closed");
    expect(proposal(SHARED).alreadyDone).toBeUndefined();
  });
});

describe("«Già fatta» sulle proposte del calendario (prototipo)", () => {
  const original = calendarParticipants.of;
  afterEach(() => {
    calendarParticipants.of = original;
  });

  it("un appuntamento PASSATO resta in «Da decidere», e «Già fatta» lo toglie col traguardo completato", async () => {
    // Un appuntamento del seme, spostato a ieri: la proposta nata prima resta da decidere.
    const event = state.calendarEvents[0]!;
    const today = Date.parse(now());
    event.startsAt = new Date(today - 86_400_000).toISOString();
    event.endsAt = new Date(today - 82_800_000).toISOString();
    calendarParticipants.of = (eventId) => (eventId === event.id ? ["p-matteo"] : []);
    const id = addProposal(
      [{ fn: "createMilestone", args: { projectId: AUD, name: "Go-live", dueDate: event.startsAt.slice(0, 10) }, summary: "Milestone" }],
      { source: "calendar", sourceId: event.id },
    );
    expect((await mail.listMailDecisions()).map((v) => v.proposal.id)).toContain(id);
    expect(await mail.getMailProposal(id)).toMatchObject({ canAlreadyDone: true });
    await mail.alreadyDoneMailProposal(id);
    expect(state.milestones.find((m) => m.name === "Go-live")?.closed).toBe(true);
    expect(proposal(id)).toMatchObject({ status: "confirmed", alreadyDone: true });
    expect((await mail.listMailDecisions()).map((v) => v.proposal.id)).not.toContain(id);
  });
});
