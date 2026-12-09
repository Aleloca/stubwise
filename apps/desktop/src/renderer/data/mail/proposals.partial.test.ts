import { beforeEach, describe, expect, it } from "vitest";
import { mail, resetApi, setLatency } from "../api";
import { MAIL_CASES } from "../seed/mail";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import type { MailProposal, ProposedAction } from "../types";

// Chiusure per azione (0263, 10 dic 2026): una proposta con alcune azioni
// CHIUSE DA SOLE resta aperta; il livello dati agisce sul RESTO, come il
// server: un indice chiuso è `invalid: selection`, «Sposta» non c'è più, i
// codici nati si accumulano a quelli delle azioni chiuse.

const as = (personId: string) => setSessionPersonId(personId);
const AUD = "prj-aud";

const proposal = (id: string): MailProposal => state.mailProposals.find((p) => p.id === id)!;
const message = (id: string) => state.mailMessages.find((m) => m.id === id)!;
const tasksTitled = (title: string) => state.tasks.filter((t) => t.title === title);
const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
};

const ACTIONS: ProposedAction[] = [
  { fn: "createTask", args: { projectId: AUD, title: "Partial: first, done on its own" }, summary: "first" },
  { fn: "createTask", args: { projectId: AUD, title: "Partial: second" }, summary: "second" },
  { fn: "createTask", args: { projectId: AUD, title: "Partial: third" }, summary: "third" },
];

/** Una proposta aperta di tre task, con l'azione 0 chiusa da sola (la task nata chiusa `AUD-90`). */
function addPartial(closed: number[] = [0]): string {
  const id = `mp-partial-${state.mailProposals.length}`;
  state.mailProposals.push({
    id,
    source: "email",
    sourceId: message(MAIL_CASES.shared).messageId,
    projectId: AUD,
    actions: ACTIONS.map((a) => ({ ...a, args: { ...a.args } })),
    excerpt: "Three things.",
    createdAt: "2026-10-23T10:00:00Z",
    status: "open",
    decidedById: null,
    decidedAt: null,
    resultCodes: [],
    error: null,
    handedAt: null,
    handedById: null,
    autoDone: closed.map((index) => ({ index, result: { kind: "task", id: `t-auto-${index}`, code: `AUD-9${index}` }, at: "2026-10-23T11:00:00Z" })),
  });
  return id;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  as("p-matteo");
});

describe("una proposta eseguita in parte (prototipo)", () => {
  it("si conferma e si segna già fatta sul resto; non si sposta; tutto chiuso = niente da confermare", async () => {
    const id = addPartial();
    expect(await mail.getMailProposal(id)).toMatchObject({ canConfirm: true, canAlreadyDone: true, canReassign: false });
    const all = addPartial([0, 1, 2]);
    expect(await mail.getMailProposal(all)).toMatchObject({ canConfirm: false, canAlreadyDone: false });
  });

  it("«Conferma» senza indici crea solo il resto: confermata per intero (nessuna parziale), i codici accumulati", async () => {
    const id = addPartial();
    expect(await mail.confirmMailProposal(id)).toMatchObject({ status: "confirmed" });
    expect(tasksTitled("Partial: first, done on its own")).toHaveLength(0);
    expect(tasksTitled("Partial: second")).toHaveLength(1);
    expect(tasksTitled("Partial: third")).toHaveLength(1);
    const p = proposal(id);
    expect(p.confirmedActions).toBeUndefined();
    expect(p.resultCodes[0]).toBe("AUD-90");
    expect(p.resultCodes).toHaveLength(3);
  });

  it("«Conferma» di una parte del resto: le azioni confermate sono quelle chiuse da sole più le scelte", async () => {
    const id = addPartial();
    await mail.confirmMailProposal(id, { actionIndexes: [2] });
    expect(proposal(id).confirmedActions).toEqual([0, 2]);
    expect(tasksTitled("Partial: second")).toHaveLength(0);
  });

  it("un indice chiuso da solo è `invalid: selection`, per la conferma e per «Già fatta», e niente cambia", async () => {
    const id = addPartial();
    expect((await errorOf(mail.confirmMailProposal(id, { actionIndexes: [0, 1] }))).message).toBe("invalid: selection");
    expect((await errorOf(mail.alreadyDoneMailProposal(id, { actionIndexes: [0] }))).message).toBe("invalid: selection");
    expect(proposal(id).status).toBe("open");
  });

  it("il seme ha una proposta eseguita in parte, con un «Sembra fatta · mail» su un'azione", () => {
    const p = proposal("mp-vrd-plans-partial");
    expect(p.status).toBe("open");
    expect(p.autoDone).toEqual([expect.objectContaining({ index: 0, result: expect.objectContaining({ code: "VRD-4" }) })]);
    expect(p.seemsDoneBy).toMatchObject({ kind: "mail", actionIndices: [2], emailMessageId: MAIL_CASES.vrdBooking });
  });
});
