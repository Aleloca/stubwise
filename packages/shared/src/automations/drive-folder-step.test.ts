import { describe, expect, it } from "vitest";
import { AUTOMATION_W5_AVAILABILITY } from "./availability.js";
import { advance, initialState } from "./engine.js";
import { availableFields } from "./fields.js";
import { untrustedTargets } from "./taint.js";
import type { AutomationFlow, Step } from "./types.js";
import { validateFlow, type ValidateContext } from "./validate.js";

/**
 * Sviluppo prodotti, fetta 5, task 9: il passo «crea cartella Google» (D3,
 * S5). Prende il traguardo da una chiave, scrive `cartella.url` e
 * `cartella.nome`; vale solo nelle automazioni di progetto; un traguardo
 * scelto da un dato di fuori chiede l'approvazione (F3-1).
 */

const auto = { mode: "auto" } as const;
const folderStep = (over: Partial<Extract<Step, { kind: "createDriveFolder" }>> = {}): Step => ({ id: "cf", kind: "createDriveFolder", milestoneKey: "traguardo.id", approval: auto, ...over });
const email: Step = { id: "e", kind: "sendEmail", to: "team@acme.test", subject: "Cartella", body: "Ecco: {{cartella.url}}", attachRefs: [], approval: auto } as Step;
const flow = (steps: Step[], over: Partial<AutomationFlow> = {}): AutomationFlow => ({ trigger: { kind: "stubwise", event: "milestone_created" }, titleTemplate: "{{traguardo.nome}}", steps, ...over });
const ctx: ValidateContext = { projectId: "p-1", sources: [], customFields: { task: [], milestone: [] } } as unknown as ValidateContext;
const codes = (f: AutomationFlow, c: ValidateContext = ctx) => validateFlow(f, c).map((i) => i.code);

describe("«crea cartella Google»: la validazione", () => {
  it("è nell'onda W5 e il flusso tipico (un traguardo creato → la cartella → un'email col link) è valido", () => {
    expect(AUTOMATION_W5_AVAILABILITY.steps).toContain("createDriveFolder");
    expect(codes(flow([folderStep(), email]))).toEqual([]);
  });

  it("i dati `cartella.url` e `cartella.nome` ci sono DOPO il passo", () => {
    const keys = (path: string) => availableFields(flow([folderStep(), email]), path).map((f) => f.key);
    expect(keys("0")).not.toContain("cartella.url");
    expect(keys("1")).toEqual(expect.arrayContaining(["cartella.url", "cartella.nome"]));
  });

  it("in un'automazione generale: `project_only`", () => {
    expect(codes(flow([folderStep()]), { ...ctx, projectId: null } as ValidateContext)).toContain("project_only");
  });

  it("senza traguardo, o con una chiave che non c'è: incompleto / riferimento ignoto", () => {
    expect(codes(flow([folderStep({ milestoneKey: "" })]))).toContain("incomplete");
    expect(codes(flow([folderStep({ milestoneKey: "inesistente.id" })]))).toContain("unknown_ref");
  });

  it("`cartella` è una radice riservata: un passo non la usa come nome", () => {
    const named = { id: "ct", kind: "createTask", title: "X", description: "", assignee: null, dueInDays: null, project: { mode: "own" }, milestoneRef: null, approval: auto, as: "cartella" } as Step;
    expect(codes(flow([named]))).toContain("bad_name");
  });
});

describe("«crea cartella Google»: la tinta (F3-1)", () => {
  it("un traguardo scelto da Claude che legge un'email chiede l'approvazione; quello dell'evento no", () => {
    const claude: Step = { id: "cl", kind: "claude", instruction: "Quale traguardo?", inputs: ["email.testo"], outcomes: [], fields: [{ key: "trag", label: "Traguardo", type: "text" }], branches: {} };
    const mail = flow([claude, folderStep({ milestoneKey: "trag" })], { trigger: { kind: "stubwise", event: "mail_received" }, titleTemplate: "Mail" });
    expect(untrustedTargets(mail, []).map((t) => [t.stepId, t.approved])).toEqual([["cf", false]]);
    expect(untrustedTargets(flow([folderStep()]), [])).toEqual([]);
  });
});

describe("«crea cartella Google»: il motore", () => {
  it("chiede l'effetto col traguardo dell'evento, poi scrive `cartella.url` e `cartella.nome` per i passi dopo", () => {
    const s1 = advance(initialState(flow([folderStep(), email]), "2027-01-04T08:00:00Z"), { kind: "start", event: { traguardo: { id: "m-1", nome: "Lancio" } } });
    expect(s1.effects[0]).toMatchObject({ kind: "createDriveFolder", args: { milestoneId: "m-1" } });
    const s2 = advance(s1.state, { kind: "effect_result", ok: true, codes: [], fields: { url: "https://drive.google.com/drive/folders/g1", nome: "Lancio" } });
    expect(s2.state.vars).toMatchObject({ "cartella.url": "https://drive.google.com/drive/folders/g1", "cartella.nome": "Lancio" });
    expect(s2.log.at(-1)).toMatchObject({ stepId: "cf", outcome: "ok", output: { "cartella.nome": "Lancio" } });
    expect(s2.effects[0]).toMatchObject({ kind: "sendEmail" });
    expect((s2.effects[0] as unknown as { args: { body: string } }).args.body).toBe("Ecco: https://drive.google.com/drive/folders/g1");
  });
});
