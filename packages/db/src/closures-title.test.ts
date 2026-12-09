import { describe, expect, it } from "vitest";
import { PROPOSAL_CLOSURE_TITLE_MAX, proposalClosureTitle } from "./closures.js";

/**
 * Come una proposta della posta si mostra al modello che decide se è fatta
 * (9 dic 2026, il caso Stucchi): le AZIONI, poi il riassunto della mail come
 * contesto. Il riassunto descrive la mail, le azioni il lavoro.
 */
const STUCCHI_SUMMARY = "Elisa Pezzoli conferma che il velo di caricamento non compare più e approva il caricamento di reCAPTCHA solo dove serve.";

describe("proposalClosureTitle", () => {
  it("le azioni prima, ognuna col suo tipo, poi il riassunto come contesto", () => {
    const title = proposalClosureTitle({
      version: 2,
      summary: STUCCHI_SUMMARY,
      actions: [
        { type: "create_task", args: { title: "Stucchi: caricare reCAPTCHA solo sulle pagine con form", description: "…", assigneeId: null, dueDate: null } },
        { type: "create_task", args: { title: "Risposta vuota dello schema CF7 e CSS 404", description: "…" } },
      ],
    });
    expect(title).toBe(`task: Stucchi: caricare reCAPTCHA solo sulle pagine con form · task: Risposta vuota dello schema CF7 e CSS 404 — context: ${STUCCHI_SUMMARY}`);
  });

  it("ogni tipo d'azione ha la sua etichetta; nessun uuid (ticketId, assigneeId) entra", () => {
    const ticketId = "7d0c2a8e-1111-4222-8333-944455556666";
    const assigneeId = "1b2c3d4e-aaaa-4bbb-8ccc-ddddeeeeffff";
    const title = proposalClosureTitle({
      summary: "",
      actions: [
        { type: "create_backlog_item", args: { title: "Esportazione CSV" } },
        { type: "update_ticket", args: { ticketId, patch: { status: "done", priority: "high", assigneeId } } },
        { type: "comment_ticket", args: { ticketId, body: "Il cliente conferma" } },
        { type: "create_milestone", args: { name: "Fiera di marzo", dueDate: null } },
        { type: "record_decision", args: { title: "reCAPTCHA solo sui form", decision: "…", ticketId: null } },
        { type: "update_ticket", args: { ticketId, patch: { assigneeId } } },
      ],
    });
    expect(title).toBe(
      "request: Esportazione CSV · update a task: status done, priority high · comment on a task: Il cliente conferma · milestone: Fiera di marzo · decision: reCAPTCHA solo sui form · update a task",
    );
    expect(title).not.toContain(ticketId);
    expect(title).not.toContain(assigneeId);
  });

  it("senza azioni (una «Quale progetto?») solo il riassunto; la forma di prima (`proposals[].consequence`) vale come azione", () => {
    expect(proposalClosureTitle({ summary: STUCCHI_SUMMARY, actions: [], choose: { projectIds: ["x"] } })).toBe(STUCCHI_SUMMARY);
    expect(proposalClosureTitle({ summary: "La mail", proposals: [{ consequence: "Crea la task «Fissare la call con Trustpilot»" }] })).toBe(
      "action: Crea la task «Fissare la call con Trustpilot» — context: La mail",
    );
    expect(proposalClosureTitle({})).toBe("");
  });

  it("i titoli mancanti o vuoti si saltano, un tipo sconosciuto pure; gli spazi si comprimono", () => {
    const title = proposalClosureTitle({
      summary: "  Organizzato   per mercoledì alle 10  ",
      actions: [{ type: "create_task", args: { title: "   " } }, { type: "create_task" }, { type: "magic", args: { title: "X" } }, { type: "create_task", args: { title: "Fissare la call\ncon Trustpilot" } }, null],
    });
    expect(title).toBe("task: Fissare la call con Trustpilot — context: Organizzato per mercoledì alle 10");
  });

  it("il tetto: al più 400 caratteri, le azioni hanno la precedenza e il contesto si toglie se non ce ne sta un pezzo leggibile", () => {
    const long = "a".repeat(380);
    const onlyActions = proposalClosureTitle({ summary: STUCCHI_SUMMARY, actions: [{ type: "create_task", args: { title: long } }] });
    expect(onlyActions).toBe(`task: ${long}`);
    const huge = proposalClosureTitle({ summary: STUCCHI_SUMMARY, actions: [{ type: "create_task", args: { title: "b".repeat(600) } }] });
    expect(huge).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(huge.endsWith("…")).toBe(true);
    expect(huge).not.toContain("context");
    const withContext = proposalClosureTitle({ summary: "c".repeat(600), actions: [{ type: "create_task", args: { title: "Breve" } }] });
    expect(withContext).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(withContext.startsWith("task: Breve — context: ccc")).toBe(true);
    expect(proposalClosureTitle({ summary: "d".repeat(600) })).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
  });

  it("il taglio non spezza una coppia di surrogati (un'emoji sul bordo del tetto)", () => {
    const title = proposalClosureTitle({ summary: "", actions: [{ type: "create_task", args: { title: `${"a".repeat(392)}😀😀😀😀` } }] });
    expect(title.length).toBeLessThanOrEqual(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
    // Nessun surrogato orfano: ogni alto è seguito dal suo basso.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title)).toBe(false);
  });
});
