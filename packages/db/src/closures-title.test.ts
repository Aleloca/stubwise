import { describe, expect, it } from "vitest";
import { PROPOSAL_ACTION_DETAIL_MAX } from "@stubwise/shared";
import { PROPOSAL_CLOSURE_TITLE_MAX, proposalClosureTitle } from "./closures.js";

/**
 * Come una proposta della posta si mostra al modello che decide se è fatta
 * (9 dic 2026, il caso Valsecchi): le AZIONI, poi il riassunto della mail come
 * contesto. Il riassunto descrive la mail, le azioni il lavoro.
 */
const VALSECCHI_SUMMARY = "Elisa Fontana conferma che il banner dei cookie non compare più e approva il caricamento di reCAPTCHA solo dove serve.";

describe("proposalClosureTitle", () => {
  it("le azioni prima, ognuna col suo tipo, poi il riassunto come contesto", () => {
    const title = proposalClosureTitle({
      version: 2,
      summary: VALSECCHI_SUMMARY,
      actions: [
        { type: "create_task", args: { title: "Valsecchi: caricare reCAPTCHA solo sulle pagine con form", description: "…", assigneeId: null, dueDate: null } },
        { type: "create_task", args: { title: "Risposta vuota dell'API del modulo e CSS 404", description: "…" } },
      ],
    });
    expect(title).toBe(`task: Valsecchi: caricare reCAPTCHA solo sulle pagine con form (…) · task: Risposta vuota dell'API del modulo e CSS 404 (…) — context: ${VALSECCHI_SUMMARY}`);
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
      "request: Esportazione CSV · update a task: status done, priority high · comment on a task: Il cliente conferma · milestone: Fiera di marzo · decision: reCAPTCHA solo sui form (…) · update a task",
    );
    expect(title).not.toContain(ticketId);
    expect(title).not.toContain(assigneeId);
  });

  it("senza azioni (una «Quale progetto?») solo il riassunto; la forma di prima (`proposals[].consequence`) vale come azione", () => {
    expect(proposalClosureTitle({ summary: VALSECCHI_SUMMARY, actions: [], choose: { projectIds: ["x"] } })).toBe(VALSECCHI_SUMMARY);
    expect(proposalClosureTitle({ summary: "La mail", proposals: [{ consequence: "Crea la task «Fissare la call con Reviewly»" }] })).toBe(
      "action: Crea la task «Fissare la call con Reviewly» — context: La mail",
    );
    expect(proposalClosureTitle({})).toBe("");
  });

  it("i titoli mancanti o vuoti si saltano, un tipo sconosciuto pure; gli spazi si comprimono", () => {
    const title = proposalClosureTitle({
      summary: "  Organizzato   per mercoledì alle 10  ",
      actions: [{ type: "create_task", args: { title: "   " } }, { type: "create_task" }, { type: "magic", args: { title: "X" } }, { type: "create_task", args: { title: "Fissare la call\ncon Reviewly" } }, null],
    });
    expect(title).toBe("task: Fissare la call con Reviewly — context: Organizzato per mercoledì alle 10");
  });

  it("la descrizione di una task o di una richiesta e il testo di una decisione entrano fra parentesi (il caso Valsecchi); senza descrizione solo il titolo", () => {
    const title = proposalClosureTitle({
      summary: VALSECCHI_SUMMARY,
      actions: [
        { type: "create_task", args: { title: "Caricare reCAPTCHA solo sulle pagine con form", description: "Caricarlo solo dove c'è un form, oppure alla prima interazione con il form.", assigneeId: null } },
        { type: "create_backlog_item", args: { title: "Esportazione CSV", description: "" } },
        { type: "record_decision", args: { title: "reCAPTCHA", decision: "Si carica solo quando serve." } },
      ],
    });
    expect(title).toBe(
      `task: Caricare reCAPTCHA solo sulle pagine con form (Caricarlo solo dove c'è un form, oppure alla prima interazione con il form.) · request: Esportazione CSV · decision: reCAPTCHA (Si carica solo quando serve.) — context: ${VALSECCHI_SUMMARY}`,
    );
  });

  it("una descrizione lunga (e il corpo di un commento) si tagliano a PROPOSAL_ACTION_DETAIL_MAX, con «…»; mai un uuid", () => {
    const ticketId = "7d0c2a8e-1111-4222-8333-944455556666";
    const title = proposalClosureTitle({
      summary: "",
      actions: [
        { type: "create_task", args: { title: "T", description: "d".repeat(500), assigneeId: ticketId } },
        { type: "comment_ticket", args: { ticketId, body: "c".repeat(500) } },
      ],
    });
    expect(title).toBe(`task: T (${"d".repeat(PROPOSAL_ACTION_DETAIL_MAX - 1)}…) · comment on a task: ${"c".repeat(PROPOSAL_ACTION_DETAIL_MAX - 1)}…`);
    expect(title).not.toContain(ticketId);
  });

  it("il tetto: al più PROPOSAL_CLOSURE_TITLE_MAX, le azioni hanno la precedenza e il contesto si toglie se non ce ne sta un pezzo leggibile", () => {
    expect(PROPOSAL_CLOSURE_TITLE_MAX).toBe(900);
    // Tre azioni con la descrizione piena e il contesto ci stanno.
    const three = proposalClosureTitle({
      summary: VALSECCHI_SUMMARY,
      actions: [1, 2, 3].map((n) => ({ type: "create_task", args: { title: `Task ${n}`, description: "x".repeat(150) } })),
    });
    expect(three).toContain("context:");
    expect(three.length).toBeLessThanOrEqual(PROPOSAL_CLOSURE_TITLE_MAX);
    const long = "a".repeat(PROPOSAL_CLOSURE_TITLE_MAX - 20);
    expect(proposalClosureTitle({ summary: VALSECCHI_SUMMARY, actions: [{ type: "create_task", args: { title: long } }] })).toBe(`task: ${long}`);
    const huge = proposalClosureTitle({ summary: VALSECCHI_SUMMARY, actions: [{ type: "create_task", args: { title: "b".repeat(1500) } }] });
    expect(huge).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(huge.endsWith("…")).toBe(true);
    expect(huge).not.toContain("context");
    const withContext = proposalClosureTitle({ summary: "c".repeat(1500), actions: [{ type: "create_task", args: { title: "Breve" } }] });
    expect(withContext).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(withContext.startsWith("task: Breve — context: ccc")).toBe(true);
    expect(proposalClosureTitle({ summary: "d".repeat(1500) })).toHaveLength(PROPOSAL_CLOSURE_TITLE_MAX);
  });

  it("il taglio non spezza una coppia di surrogati (un'emoji sul bordo del tetto)", () => {
    const title = proposalClosureTitle({ summary: "", actions: [{ type: "create_task", args: { title: `${"a".repeat(PROPOSAL_CLOSURE_TITLE_MAX - 8)}😀😀😀😀` } }] });
    expect(title.length).toBeLessThanOrEqual(PROPOSAL_CLOSURE_TITLE_MAX);
    expect(title.endsWith("…")).toBe(true);
    // Nessun surrogato orfano: ogni alto è seguito dal suo basso.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title)).toBe(false);
  });
});
