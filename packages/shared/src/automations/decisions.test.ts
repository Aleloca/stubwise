import { describe, expect, it } from "vitest";
import { advance, initialState, type EngineState, type EngineStep, type LogRow } from "./engine.js";
import { availableFields } from "./fields.js";
import { restoreState } from "./restore.js";
import { taintedKeys, untrustedTargets } from "./taint.js";
import type { AutomationFlow, Step } from "./types.js";
import { validateFlow, type ValidateContext } from "./validate.js";

/**
 * Sviluppo prodotti, fetta 4.2 (piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`,
 * D9–D12): «trova task», «chiedi una decisione» (l'attesa senza scadenza e i
 * dati `decisione.*`), «registra decisione» (`claude_in_decision`) e
 * «aggiorna task» nel motore condiviso.
 */

const auto = { mode: "auto" } as const;
const find: Step = { id: "f", kind: "findTask", milestoneKey: "task.traguardo.id", taskTypeId: "tt-2", openOnly: true, as: "fase", approval: auto };
const ask: Step = {
  id: "d",
  kind: "askDecision",
  taskKey: "task.id",
  who: { personId: "u-lead" },
  question: "Approvare {{task.titolo}}?",
  options: ["Approvato", "Non approvato"],
  approval: auto,
};
const record: Step = {
  id: "r",
  kind: "recordDecision",
  title: "Fase {{task.titolo}}",
  decision: "{{decisione.risposta}}",
  context: "",
  consequences: "",
  taskKey: "task.id",
  decidedBy: { personRef: "decisione.da" },
  approval: auto,
};
const update: Step = { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: "st-active", dueDate: { from: "now", days: 7 }, approval: auto };
const flow2: AutomationFlow = {
  trigger: { kind: "stubwise", event: "task_closed" },
  titleTemplate: "Fase chiusa",
  steps: [
    find,
    ask,
    record,
    {
      id: "c",
      kind: "condition",
      when: { left: { ref: "decisione.risposta" }, op: "is", right: { value: "Approvato" } },
      then: [update],
      else: [],
    },
  ],
};
const event = { task: { id: "t-1", titolo: "Concept", traguardo: { id: "m-1" } } };
const NOW = "2027-01-04T08:00:00Z";

const ok = (s: EngineStep | EngineState, fields?: Record<string, unknown>) =>
  advance("state" in s ? s.state : s, { kind: "effect_result", ok: true, ...(fields ? { fields } : {}) });
const argsOf = (s: EngineStep) => (s.effects[0] as { args: Record<string, unknown> }).args;

/** Fino all'attesa della decisione: trova, poi chiede. */
function untilWaiting() {
  const s1 = advance(initialState(flow2, NOW), { kind: "start", event });
  const s2 = ok(s1, { trovata: true, id: "t-2", codice: "BRV-2", titolo: "Design" });
  const s3 = ok(s2, { decisionId: "dr-1" });
  return { s1, s2, s3 };
}

const saved = (st: EngineState, log: LogRow[]) => ({
  event: st.event,
  vars: st.vars,
  cursor: st.cursor,
  status: st.status,
  waitingUntil: st.waitingUntil,
  log: log.map((r) => ({ ...r, at: NOW })),
});

describe("«trova task» (D9)", () => {
  it("chiede traguardo, tipo e «solo aperte», e scrive i dati col nome", () => {
    const { s1, s2 } = untilWaiting();
    expect(s1.effects[0]!.kind).toBe("findTask");
    expect(argsOf(s1)).toEqual({ milestoneId: "m-1", taskTypeId: "tt-2", openOnly: true });
    expect(s2.state.vars).toMatchObject({ "fase.trovata": true, "fase.id": "t-2", "fase.codice": "BRV-2" });
  });

  it("i dati sono disponibili ai passi dopo, `trovata` compresa", () => {
    const keys = availableFields(flow2, "1").map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(["fase.trovata", "fase.id", "fase.scadenza"]));
    expect(availableFields(flow2, "0").map((f) => f.key)).not.toContain("fase.id");
  });
});

describe("«chiedi una decisione» (D10, P3)", () => {
  it("la richiesta va all'esecutore coi modelli compilati, poi l'esecuzione aspetta senza scadenza", () => {
    const { s2, s3 } = untilWaiting();
    expect(s2.effects[0]!.kind).toBe("askDecision");
    expect(argsOf(s2)).toEqual({ taskId: "t-1", who: { personId: "u-lead" }, question: "Approvare Concept?", options: ["Approvato", "Non approvato"] });
    expect(s3.effects).toEqual([]);
    expect(s3.state.status).toBe("waiting_event");
    expect(s3.state.waitingUntil).toBeNull();
    expect(s3.state.awaiting).toEqual({ kind: "decision", path: "1", decisionId: "dr-1" });
    expect(s3.log.at(-1)).toMatchObject({ stepId: "d", outcome: "waiting", output: { richiesta: "dr-1" } });
  });

  it("il tempo che passa non la muove (nessuna scadenza)", () => {
    const { s3 } = untilWaiting();
    const later = advance(s3.state, { kind: "time", now: "2030-01-01T00:00:00Z" });
    expect(later.state.status).toBe("waiting_event");
    expect(later.log).toEqual([]);
  });

  it("la risposta scrive i tre dati e il flusso prosegue nel ramo giusto", () => {
    const { s3 } = untilWaiting();
    const s4 = advance(s3.state, { kind: "event", payload: { kind: "decision", decisionId: "dr-1", arrivata: true, risposta: "Approvato", da: "u-lead" } });
    expect(s4.state.vars).toMatchObject({ "decisione.arrivata": true, "decisione.risposta": "Approvato", "decisione.da": "u-lead" });
    expect(s4.log[0]).toMatchObject({ stepId: "d", outcome: "ok", output: { "decisione.risposta": "Approvato" } });
    // Poi «registra decisione», con chi ha risposto come «ha deciso» (P4).
    expect(s4.effects[0]!.kind).toBe("recordDecision");
    expect(argsOf(s4)).toEqual({ title: "Fase Concept", decision: "Approvato", context: "", consequences: "", taskId: "t-1", decidedBy: { personId: "u-lead" } });
    const s5 = ok(s4);
    expect(s5.effects[0]!.kind).toBe("updateTask");
    expect(argsOf(s5)).toMatchObject({ taskId: "t-2", statusId: "st-active", dueDate: { anchor: NOW, days: 7 }, assignee: null, fields: [] });
    expect(ok(s5).state.status).toBe("done");
  });

  it("«Non approvato» salta l'aggiornamento", () => {
    const { s3 } = untilWaiting();
    const s4 = advance(s3.state, { kind: "event", payload: { kind: "decision", decisionId: "dr-1", arrivata: true, risposta: "Non approvato", da: "u-lead" } });
    const s5 = ok(s4);
    expect(s5.effects).toEqual([]);
    expect(s5.state.status).toBe("done");
  });

  it("ritirata: `arrivata = false` e i dati vuoti, mai quelli di prima", () => {
    const { s3 } = untilWaiting();
    const stale = { ...s3.state, vars: { ...s3.state.vars, "decisione.risposta": "Approvato", "decisione.da": "u-old" } };
    const s4 = advance(stale, { kind: "event", payload: { kind: "decision", decisionId: "dr-1", arrivata: false, risposta: "x", da: "y" } });
    expect(s4.state.vars).toMatchObject({ "decisione.arrivata": false, "decisione.risposta": "", "decisione.da": "" });
    expect(s4.log[0]).toMatchObject({ outcome: "ok", why: { code: "decisionWithdrawn" } });
  });

  it("la sveglia di un'altra decisione, o di un'email, non la muove", () => {
    const { s3 } = untilWaiting();
    expect(advance(s3.state, { kind: "event", payload: { kind: "decision", decisionId: "dr-9", arrivata: true, risposta: "Approvato", da: "u" } }).state.status).toBe("waiting_event");
    expect(advance(s3.state, { kind: "event", payload: { kind: "reply", to: "d", text: "ok" } }).state.status).toBe("waiting_event");
  });

  it("la ripresa: lo stato salvato torna ad aspettare la stessa decisione, e conta l'effetto una volta", () => {
    const { s1, s2, s3 } = untilWaiting();
    const log = [...s1.log, ...s2.log, ...s3.log];
    const back = restoreState(flow2, saved(s3.state, log), NOW);
    expect(back.status).toBe("waiting_event");
    expect(back.awaiting).toEqual({ kind: "decision", path: "1", decisionId: "dr-1" });
    expect(back.effectsSent).toBe(s3.state.effectsSent);
    const s4 = advance(back, { kind: "event", payload: { kind: "decision", decisionId: "dr-1", arrivata: true, risposta: "Approvato", da: "u-lead" } });
    expect(s4.effects[0]!.kind).toBe("recordDecision");
    // Dopo l'arrivo la riga `ok` non conta una seconda volta (a esecuzione finita: un effetto in volo si conta quando riparte).
    const no = advance(back, { kind: "event", payload: { kind: "decision", decisionId: "dr-1", arrivata: true, risposta: "Non approvato", da: "u-lead" } });
    const end = ok(no);
    expect(end.state.status).toBe("done");
    const after = restoreState(flow2, saved(end.state, [...log, ...no.log, ...end.log]), NOW);
    expect(after.effectsSent).toBe(3);
    expect(end.state.effectsSent).toBe(3);
  });

  it("una decisione con approvazione chiede prima l'approvazione, poi la richiesta", () => {
    const f: AutomationFlow = { ...flow2, steps: [{ ...ask, approval: { mode: "ask", who: { owner: true } } } as Step] };
    const s1 = advance(initialState(f, NOW), { kind: "start", event });
    expect(s1.state.status).toBe("waiting_approval");
    expect(s1.state.awaiting).toMatchObject({ kind: "approval", preview: { domanda: "Approvare Concept?", chi: "u-lead" } });
    const s2 = advance(s1.state, { kind: "approved", path: "0", byId: "owner" });
    expect(s2.effects[0]!.kind).toBe("askDecision");
  });
});

describe("validazione dei passi nuovi", () => {
  const ctx: ValidateContext = { sources: [], canApprove: () => true, projectId: "p-1" };

  it("il flusso 2 è valido", () => {
    expect(validateFlow(flow2, ctx)).toEqual([]);
  });

  it("in una generale «trova task» e «aggiorna task» sono `project_only`", () => {
    const codes = validateFlow(flow2, { ...ctx, projectId: null }).map((i) => [i.path, i.code]);
    expect(codes).toEqual(expect.arrayContaining([["0", "project_only"], ["3/then/0", "project_only"]]));
  });

  it("una chiave della task non disponibile, un «aggiorna» senza cambi, una domanda vuota", () => {
    const steps: Step[] = [
      { ...ask, taskKey: "fase.id", question: "" } as Step,
      { id: "u", kind: "updateTask", taskKey: "task.id", approval: auto },
    ];
    const issues = validateFlow({ ...flow2, steps }, ctx).map((i) => [i.path, i.code]);
    expect(issues).toEqual(expect.arrayContaining([["0", "incomplete"], ["0", "unknown_ref"], ["1", "incomplete"]]));
  });

  it("il nome di «trova task» segue le regole dei nomi", () => {
    const issues = validateFlow({ ...flow2, steps: [{ ...find, as: "task" } as Step] }, ctx);
    expect(issues.map((i) => i.code)).toContain("bad_name");
  });

  describe("`claude_in_decision` (D11: il registro non è mai scritto dall'AI)", () => {
    const claude = (branch: Step[]): Step => ({
      id: "cl",
      kind: "claude",
      instruction: "Riassumi",
      inputs: ["task.titolo"],
      outcomes: ["ok"],
      fields: [
        { key: "sintesi", label: "Sintesi", type: "text" },
        { key: "punti", label: "Punti", type: "list", of: [{ key: "testo", label: "Testo", type: "text" }] },
      ],
      branches: { ok: branch },
    });
    const rec = (over: Partial<Extract<Step, { kind: "recordDecision" }>>): Step => ({ ...(record as Extract<Step, { kind: "recordDecision" }>), decidedBy: null, ...over });
    const codes = (steps: Step[]) => validateFlow({ ...flow2, steps }, ctx).map((i) => i.code);

    it("un campo di Claude dopo il passo, nei testi", () => {
      expect(codes([claude([]), rec({ decision: "{{sintesi}}" })])).toContain("claude_in_decision");
    });

    it("dentro il ramo di Claude", () => {
      expect(codes([claude([rec({ context: "Vedi {{sintesi}}" })])])).toContain("claude_in_decision");
    });

    it("l'elemento di un «per ogni» su un elenco di Claude, dentro il suo ramo (review focus 5)", () => {
      const loop: Step = { id: "fe", kind: "forEach", list: "punti", as: "p", steps: [rec({ title: "Punto {{p.testo}}" })] };
      expect(codes([claude([loop])])).toContain("claude_in_decision");
    });

    it("chi ha deciso da un campo persona di Claude", () => {
      const c = claude([]) as Extract<Step, { kind: "claude" }>;
      const withPerson = { ...c, fields: [...c.fields, { key: "chi", label: "Chi", type: "person" as const }] };
      expect(codes([withPerson, rec({ decidedBy: { personRef: "chi" } })])).toContain("claude_in_decision");
    });

    // Review PR #225, I2: il dato di Claude segue anche quando passa da un altro passo.
    const mk = (over: Record<string, unknown>): Step =>
      ({ id: "ct", kind: "createTask", title: "Fase", description: "", assignee: null, dueInDays: null, project: { mode: "own" }, milestoneRef: null, approval: auto, as: "x", ...over }) as Step;

    it("passato da «crea task»: il titolo da Claude rende di Claude i dati della task creata", () => {
      expect(codes([claude([]), mk({ title: "{{sintesi}}" }), rec({ decision: "{{x.titolo}}" })])).toContain("claude_in_decision");
      expect(codes([claude([]), mk({ description: "{{punti}}" }), rec({ title: "{{x.codice}}" })])).toContain("claude_in_decision");
    });

    it("passato da «crea task» dentro il ramo di Claude, e a catena da due passi", () => {
      const second = mk({ id: "ct2", as: "y", title: "Segue {{x.titolo}}" });
      expect(codes([claude([mk({ title: "{{sintesi}}" }), second, rec({ context: "{{y.titolo}}" })])])).toContain("claude_in_decision");
    });

    it("passato da «crea task»: un valore di un campo o una data da Claude rendono di Claude i dati (review della #227, 3)", () => {
      const c = claude([]) as Extract<Step, { kind: "claude" }>;
      const withDate = { ...c, fields: [...c.fields, { key: "quando", label: "Quando", type: "date" as const }] };
      expect(codes([withDate, mk({ fields: [{ key: "budget", value: "{{sintesi}}" }] }), rec({ decision: "{{x.titolo}}" })])).toContain("claude_in_decision");
      expect(codes([withDate, mk({ startDate: { from: "quando", days: 0 } }), rec({ decision: "{{x.titolo}}" })])).toContain("claude_in_decision");
      expect(codes([withDate, mk({ dueDate: { from: "quando", days: 2 } }), rec({ decision: "{{x.titolo}}" })])).toContain("claude_in_decision");
    });

    // Review della #227, 1: tutti i «chiedi» scrivono `decisione`; conta l'ultimo prima del passo.
    describe("`decisione` è quella dell'ultimo «chiedi» prima del passo", () => {
      const fromClaude = { ...ask, id: "dA", question: "{{sintesi}}" } as Step;
      const fixed = { ...ask, id: "dB" } as Step;
      const cite = rec({ decision: "{{decisione.risposta}}" });

      it("un «chiedi» fisso dopo quello di Claude: il registro è pulito", () => {
        expect(codes([claude([]), fromClaude, fixed, cite])).not.toContain("claude_in_decision");
      });

      it("una task creata dalla risposta di Claude resta di Claude anche con un «chiedi» fisso dopo", () => {
        const mkFromAnswer = mk({ title: "{{decisione.risposta}}" });
        expect(codes([claude([]), fromClaude, mkFromAnswer, fixed, rec({ decision: "{{x.titolo}}" })])).toContain("claude_in_decision");
      });

      it("l'ordine inverso resta `claude_in_decision`", () => {
        expect(codes([claude([]), fixed, fromClaude, cite])).toContain("claude_in_decision");
      });

      it("un «chiedi» di Claude in un ramo dopo quello fisso: può essere stato preso, conta", () => {
        const branch: Step = { id: "co", kind: "condition", when: { left: { ref: "task.titolo" }, op: "is", right: { value: "X" } }, then: [fromClaude], else: [] };
        expect(codes([claude([]), fixed, branch, cite])).toContain("claude_in_decision");
      });

      it("in un giro, un «chiedi» di Claude DOPO il passo conta (il giro prima)", () => {
        const loop: Step = { id: "fe", kind: "forEach", list: "punti", as: "p", steps: [cite, fromClaude] };
        expect(codes([claude([loop])])).toContain("claude_in_decision");
      });

      // Verifica avversaria della #227: un passo `claude` annidato in un ramo o
      // in un giro prima del passo conta come quelli in vista.
      const when = { left: { ref: "task.titolo" }, op: "is", right: { value: "X" } } as const;
      const optC = { ...ask, id: "dC", options: ["{{sintesi}}", "No"] } as Step;
      const repeat = (body: Step[]): Step => ({ id: "rp", kind: "repeatUntil", max: 3, until: when, steps: body, onLimit: [] }) as Step;

      it("B1: un Claude e un «chiedi» con la sua opzione dentro un ramo", () => {
        const branch: Step = { id: "co", kind: "condition", when, then: [claude([]), optC], else: [] };
        expect(codes([fixed, branch, cite])).toContain("claude_in_decision");
      });

      it("B3: un Claude e un «chiedi» dentro un giro prima del passo", () => {
        expect(codes([fixed, repeat([claude([]), optC]), cite])).toContain("claude_in_decision");
      });

      it("B4: il passo nel giro, prima del Claude e del «chiedi» (il giro prima)", () => {
        expect(codes([fixed, repeat([cite, claude([]), optC])])).toContain("claude_in_decision");
      });

      it("D1: una task scritta con un testo di Claude e poi ritrovata da «trova task»", () => {
        const noName = mk({ as: undefined, title: "{{sintesi}}" });
        expect(codes([claude([]), noName, find, rec({ decision: "{{fase.titolo}}" })])).toContain("claude_in_decision");
        const upd = { id: "u0", kind: "updateTask", taskKey: "task.id", fields: [{ key: "budget", value: "{{sintesi}}" }], approval: auto } as Step;
        expect(codes([claude([]), upd, find, rec({ decision: "{{fase.titolo}}" })])).toContain("claude_in_decision");
        // senza testi di Claude, la task trovata resta dei dati del database
        expect(codes([claude([]), mk({ as: undefined, title: "{{task.titolo}}" }), find, rec({ decision: "{{fase.titolo}}" })])).not.toContain("claude_in_decision");
      });
    });

    // Ritocco dopo la #225: una SCELTA di Claude non scrive dati di Claude, li
    // rende non fidati: il testo del registro che li cita chiede l'approvazione.
    describe("una scelta di Claude rende i dati non fidati, non di Claude", () => {
      const c = claude([]) as Extract<Step, { kind: "claude" }>;
      const picks = {
        ...c,
        fields: [...c.fields, { key: "chi", label: "Chi", type: "person" as const }, { key: "quale", label: "Quale", type: "text" as const }],
      };
      const all = (steps: Step[]) => validateFlow({ ...flow2, steps }, ctx);
      const flagged = (steps: Step[]) => all(steps).filter((i) => i.code === "untrusted_target").map((i) => i.path);

      it.each([
        ["chi decide", { ...ask, who: { personRef: "chi" } }],
        ["la task", { ...ask, taskKey: "quale" }],
      ] as const)("«chiedi una decisione»: %s", (_, step) => {
        const steps = [picks, step as Step, rec({ decision: "{{decisione.risposta}}" })];
        expect(codes(steps)).not.toContain("claude_in_decision");
        expect(flagged(steps)).toEqual(["2"]);
        const approved = rec({ decision: "{{decisione.risposta}}", approval: { mode: "ask", who: { owner: true } } });
        expect(codes([picks, step as Step, approved])).not.toContain("untrusted_target");
      });

      it("«crea task»: l'incaricato e il padre, anche a catena", () => {
        const byAssignee = [picks, mk({ assignee: { personRef: "chi" } }), rec({ decision: "{{x.titolo}}" })];
        expect(codes(byAssignee)).not.toContain("claude_in_decision");
        expect(flagged(byAssignee)).toEqual(["2"]);
        const chain = [picks, mk({ parentKey: "quale" }), mk({ id: "ct2", as: "y", parentKey: "x.id" }), rec({ context: "{{y.titolo}}" })];
        expect(codes(chain)).not.toContain("claude_in_decision");
        expect(flagged(chain)).toEqual(["3"]);
      });

      it("«trova task» in un traguardo scelto da Claude", () => {
        const steps = [picks, { ...find, milestoneKey: "quale" } as Step, rec({ decision: "{{fase.titolo}}" })];
        expect(flagged(steps)).toEqual(["2"]);
      });

      it("i dati scelti da Claude non sono «da fuori»: non li nasconde a chi guarda la run", () => {
        expect(taintedKeys({ ...flow2, steps: [picks, { ...ask, who: { personRef: "chi" } } as Step] }, [])).not.toContain("decisione");
      });

      it("una task creata dalla risposta di un «chiedi» con chi decide di Claude chiede l'approvazione, anche con un «chiedi» fisso dopo", () => {
        const byClaude = { ...ask, id: "dA", who: { personRef: "chi" } } as Step;
        const steps = [picks, byClaude, mk({ title: "{{decisione.risposta}}" }), { ...ask, id: "dB" } as Step, rec({ decision: "{{x.titolo}}" })];
        expect(flagged(steps)).toEqual(["4"]);
        // …mentre `decisione` citata direttamente è quella del «chiedi» fisso.
        expect(flagged([picks, byClaude, { ...ask, id: "dB" } as Step, rec({ decision: "{{decisione.risposta}}" })])).toEqual([]);
      });

      it("solo le scelte PRIMA del passo contano (review della #227, 2)", () => {
        const later = { ...ask, id: "dC", who: { personRef: "chi" } } as Step;
        const steps = [picks, ask, rec({ decision: "{{decisione.risposta}}" }), later];
        expect(flagged(steps)).toEqual([]);
        expect(codes(steps)).not.toContain("claude_in_decision");
      });

      it("P1 e P2: chi decide di Claude in un «chiedi» dentro un ramo o un giro", () => {
        const when = { left: { ref: "task.titolo" }, op: "is", right: { value: "X" } } as const;
        const byClaude = { ...ask, id: "dC", who: { personRef: "chi" } } as Step;
        const cite = rec({ decision: "{{decisione.risposta}}" });
        const branch: Step = { id: "co", kind: "condition", when, then: [picks, byClaude], else: [] };
        expect(flagged([ask, branch, cite])).toEqual(["2"]);
        const loop = { id: "rp", kind: "repeatUntil", max: 3, until: when, steps: [cite, picks, byClaude], onLimit: [] } as Step;
        expect(flagged([ask, loop])).toEqual(["1/repeat[0]/0"]);
      });

      // Verifica della #227 (decisione dell'orchestratrice): le uscite di «trova
      // task» sono SEMPRE non fidate — la task trovata può portare un testo
      // scritto da fuori o da Claude in un'altra esecuzione o automazione.
      describe("le uscite di «trova task» sono sempre non fidate", () => {
        const email = { id: "e0", kind: "sendEmail", to: "{{task.assegnatario.email}}", subject: "x", body: "y", attachRefs: [], approval: auto } as Step;
        const wait = { id: "w", kind: "wait", for: { replyTo: "e0", maxDays: 3 } } as Step;
        const fromReply = mk({ as: undefined, title: "{{risposta.testo}}" });

        it("un «trova task» semplice citato nel registro chiede l'approvazione", () => {
          expect(flagged([find, rec({ decision: "{{fase.titolo}}" })])).toEqual(["1"]);
          expect(codes([find, rec({ decision: "{{fase.titolo}}", approval: { mode: "ask", who: { owner: true } } })])).not.toContain("untrusted_target");
        });

        it("T1: una task creata dalla risposta a un'email e poi ritrovata, nel registro", () => {
          expect(flagged([email, wait, fromReply, find, rec({ decision: "{{fase.titolo}}" })])).toEqual(["4"]);
        });

        it("T2: la stessa, nella domanda di un «chiedi»", () => {
          expect(flagged([email, wait, fromReply, find, { ...ask, question: "Va bene {{fase.titolo}}?" } as Step])).toEqual(["4"]);
        });

        it("D3: la task col titolo di Claude creata DOPO (dall'esecuzione precedente)", () => {
          const steps = [find, rec({ decision: "{{fase.titolo}}" }), claude([]), mk({ as: undefined, title: "{{sintesi}}" })];
          expect(flagged(steps)).toEqual(["1"]);
        });
      });

      it("chi decide dal flusso e testi fissi: niente da approvare", () => {
        expect(flagged([picks, ask, rec({ decision: "{{decisione.risposta}}" })])).toEqual([]);
      });
    });

    it("passato da «chiedi una decisione»: una domanda o un'opzione di Claude rende di Claude la risposta", () => {
      expect(codes([claude([]), { ...ask, question: "{{sintesi}}" } as Step, rec({ decision: "{{decisione.risposta}}", decidedBy: null })])).toContain("claude_in_decision");
      expect(codes([claude([]), { ...ask, options: ["{{sintesi}}", "No"] } as Step, rec({ decision: "{{decisione.risposta}}", decidedBy: null })])).toContain("claude_in_decision");
    });

    it("«crea task» coi dati del flusso resta pulito, anche accanto a Claude", () => {
      expect(codes([claude([]), mk({ title: "{{task.titolo}}" }), rec({ decision: "{{x.titolo}}" })])).not.toContain("claude_in_decision");
    });

    it("«trova task» su un traguardo scelto da Claude: i dati della task trovata vengono dal database, non sono di Claude", () => {
      const c = claude([]) as Extract<Step, { kind: "claude" }>;
      const withM = { ...c, fields: [...c.fields, { key: "trag", label: "Traguardo", type: "text" as const }] };
      expect(codes([withM, { ...find, milestoneKey: "trag" } as Step, rec({ decision: "{{fase.titolo}}" })])).not.toContain("claude_in_decision");
      // …ma se il traguardo viene da un dato non fidato (Claude che legge un'email),
      // la task trovata non è fidata: un testo che la cita chiede l'approvazione.
      const fromMail = { ...withM, inputs: ["email.testo"] };
      const f: AutomationFlow = { trigger: { kind: "stubwise", event: "mail_received" }, titleTemplate: "Mail", steps: [fromMail, { ...find, milestoneKey: "trag" } as Step, rec({ decision: "{{fase.titolo}}" })] };
      expect(untrustedTargets(f, []).map((t) => t.stepId)).toEqual(["f", "r"]);
      // E la task trovata in un traguardo scelto da Claude è scelta da Claude: aggiornarla chiede l'approvazione.
      const upd: AutomationFlow = { ...f, steps: [fromMail, { ...find, milestoneKey: "trag" } as Step, update] };
      expect(untrustedTargets(upd, []).map((t) => t.stepId)).toEqual(["f", "u"]);
    });

    it("i dati del flusso vanno bene, anche accanto a un passo di Claude", () => {
      expect(codes([claude([]), rec({ title: "{{task.titolo}}" })])).not.toContain("claude_in_decision");
    });
  });
});

describe("i dati tinti scelgono la task o la persona: approvazione (F3-1)", () => {
  it("un passo di Claude che legge un'email sceglie chi decide e quale task aggiornare", () => {
    const f: AutomationFlow = {
      trigger: { kind: "stubwise", event: "mail_received" },
      titleTemplate: "Mail",
      steps: [
        { id: "cl", kind: "claude", instruction: "Chi?", inputs: ["email.testo"], outcomes: [], fields: [{ key: "chi", label: "Chi", type: "person" }, { key: "quale", label: "Quale", type: "text" }], branches: {} },
        { ...ask, taskKey: "quale", who: { personRef: "chi" } } as Step,
        { id: "u", kind: "updateTask", taskKey: "quale", statusId: "s", approval: auto },
        { ...ask, id: "d2", taskKey: "task.id", who: { personId: "u" } } as Step,
      ],
    };
    expect(untrustedTargets(f, []).map((t) => [t.stepId, t.approved])).toEqual([
      ["d", false],
      ["u", false],
    ]);
  });

  // Review PR #225, I1: un testo del registro o della domanda che cita un dato
  // non fidato (l'email, una sorgente, un webhook) chiede l'approvazione, anche
  // senza passare da Claude.
  describe("un testo che cita un dato non fidato chiede l'approvazione", () => {
    const mail = (step: Step): AutomationFlow => ({ trigger: { kind: "stubwise", event: "mail_received" }, titleTemplate: "Mail", steps: [step] });
    const rec = (over: Partial<Extract<Step, { kind: "recordDecision" }>>): Step => ({ ...(record as Extract<Step, { kind: "recordDecision" }>), title: "Fase", decision: "Sì", decidedBy: null, ...over });
    const targets = (step: Step) => untrustedTargets(mail(step), []).map((t) => [t.stepId, t.approved]);

    it.each([
      ["title", { title: "Da {{email.mittente}}" }],
      ["decision", { decision: "{{email.testo}}" }],
      ["context", { context: "Vedi {{email.oggetto}}" }],
      ["consequences", { consequences: "{{email.testo}}" }],
    ] as const)("«registra decisione»: %s", (_, over) => {
      expect(targets(rec(over))).toEqual([["r", false]]);
    });

    it("«chiedi una decisione»: la domanda", () => {
      expect(targets({ ...ask, question: "{{email.oggetto}}?" } as Step)).toEqual([["d", false]]);
    });

    it("«chiedi una decisione»: un'opzione", () => {
      expect(targets({ ...ask, options: ["Sì", "{{email.testo}}"] } as Step)).toEqual([["d", false]]);
    });

    it("con l'approvazione è a posto; i testi fissi o coi dati del flusso non chiedono niente", () => {
      expect(targets(rec({ decision: "{{email.testo}}", approval: { mode: "ask", who: { owner: true } } }))).toEqual([["r", true]]);
      const fromTask: AutomationFlow = { ...flow2, steps: [rec({ title: "Fase {{task.titolo}}" }), ask] };
      expect(untrustedTargets(fromTask, [])).toEqual([]);
    });
  });
});
