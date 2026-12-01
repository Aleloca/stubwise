import { beforeEach, describe, expect, it } from "vitest";
import { visiblePeopleFor } from "../access/whoCan";
import { wouldNotify } from "../alerts/visibility";
import { setSubscriptionAs } from "../alerts/writes";
import { automations, resetApi, setLatency } from "../api";
import { createTaskAs } from "../api-mutations";
import { automationsStartingOn } from "../automations/sources";
import type { ProposedAction, Task } from "../model";
import { PEOPLE } from "../seed/people";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { revokeProjectPermission } from "../viewer";
import { classOf, classOfGroup, type ClassReason } from "./classes";

// La classe calcolata (area 10a, Task 4; Review Focus 1). Un'azione è A
// solo se non avvisa altre persone e non fa partire un'automazione; la
// classe sale coi dati del momento e non scende mai sotto quella dichiarata.
//
// Seme: Giulia è Project Lead in MKX e in OLV (dove Marco è Developer, P3)
// e Contributor in AUD, dove Matteo segue le task nuove
// (`ALERT_SUBSCRIPTIONS`). Le automazioni le crea Roberta (full admin).

const GIULIA = "p-giulia";
const MARCO = "p-marco";
const MATTEO = "p-matteo";
const ROBERTA = "p-roberta";
const CLAUDE = "p-claude";
const MKX = "prj-mkx";
const AUD = "prj-aud";
const OLV = "prj-olv";

const as = (personId: string) => setSessionPersonId(personId);
const create = (args: Record<string, unknown>): Pick<ProposedAction, "fn" | "args"> => ({
  fn: "createTask",
  args: { title: "Prova", ...args },
});
const A = { cls: "A", reasons: [] };

beforeEach(() => {
  resetApi();
  setLatency(0);
  as(ROBERTA);
});

/** Un'automazione di Roberta su un evento di Stubwise in un progetto: accesa, in bozza o in pausa. */
async function automationOn(
  event: "task_created" | "task_closed",
  projectId: string,
  status: "active" | "draft" | "paused" = "active",
): Promise<string> {
  const a = await automations.createAutomation({
    name: `Su ${event}`,
    projectId,
    flow: {
      trigger: { kind: "stubwise", event },
      steps: [{ id: "w", kind: "wait", for: { days: 1 } }],
      titleTemplate: "{{task.codice}}",
    },
  });
  if (status !== "draft") await automations.activate(a.id);
  if (status === "paused") await automations.pause(a.id);
  return a.id;
}

describe("classOf: creare una task", () => {
  it("Giulia crea in MKX una task sua: A, nessun motivo", () => {
    expect(classOf(GIULIA, create({ projectId: MKX, assigneeId: GIULIA }))).toEqual(A);
  });

  it("una task non assegnata di Giulia in MKX, senza avvisi né automazioni: A", () => {
    expect(classOf(GIULIA, create({ projectId: MKX }))).toEqual(A);
  });

  it("in AUD, dove Matteo segue le task nuove: B, «Notifies Matteo Conti»", () => {
    expect(classOf(GIULIA, create({ projectId: AUD, assigneeId: GIULIA }))).toEqual({
      cls: "B",
      reasons: [{ kind: "notifies", personIds: [MATTEO], more: false }],
    });
  });

  it("chi chiede non è mai fra chi viene avvisato: Matteo che crea in AUD resta A", () => {
    expect(classOf(MATTEO, create({ projectId: AUD, assigneeId: MATTEO }))).toEqual(A);
  });

  it("con un'automazione attiva su task_created nel progetto: B col motivo; in bozza o in pausa: A", async () => {
    await automationOn("task_created", MKX, "draft");
    await automationOn("task_created", MKX, "paused");
    expect(classOf(GIULIA, create({ projectId: MKX, assigneeId: GIULIA }))).toEqual(A);
    const id = await automationOn("task_created", MKX);
    expect(classOf(GIULIA, create({ projectId: MKX, assigneeId: GIULIA }))).toEqual({
      cls: "B",
      reasons: [{ kind: "automation", projectId: MKX, event: "task_created" }],
    });
    expect(
      automationsStartingOn({
        event: "task_created",
        projectId: MKX,
        payload: {
          task: { codice: "MKX-99", titolo: "x", progetto: "MKX", incaricato: "", stato: "" },
        },
      }),
    ).toEqual([id]);
    // Un altro progetto non la fa partire.
    expect(classOf(GIULIA, create({ projectId: OLV, assigneeId: GIULIA }))).toEqual(A);
  });

  it("assegnata a Marco in OLV: B, «Notifies Marco Bellini» (task.assigned)", () => {
    expect(classOf(GIULIA, create({ projectId: OLV, assigneeId: MARCO }))).toEqual({
      cls: "B",
      reasons: [{ kind: "notifies", personIds: [MARCO], more: false }],
    });
  });

  it("assegnata a Claude: nessuno da avvisare (R-K5), resta A", () => {
    expect(classOf(GIULIA, create({ projectId: MKX, assigneeId: CLAUDE }))).toEqual(A);
  });

  // 0256 (1 dic 2026): una task nata in uno stato «closed» nasce fatta, e
  // `createTaskAs` non segnala né «Nuova task» né `task_created`: la classe
  // dice ciò che la scrittura fa.
  it("creata GIÀ CHIUSA: niente «Nuova task» né automazione su task_created — A; `task.assigned` resta", async () => {
    const closedOf = (projectId: string) =>
      state.statuses
        .filter((s) => s.projectId === projectId && s.family === "closed")
        .sort((a, b) => a.order - b.order)[0]!.id;
    expect(classOf(GIULIA, create({ projectId: AUD, assigneeId: GIULIA, statusId: closedOf(AUD) }))).toEqual(A);
    await automationOn("task_created", MKX);
    expect(classOf(GIULIA, create({ projectId: MKX, assigneeId: GIULIA, statusId: closedOf(MKX) }))).toEqual(A);
    expect(classOf(GIULIA, create({ projectId: OLV, assigneeId: MARCO, statusId: closedOf(OLV) }))).toEqual({
      cls: "B",
      reasons: [{ kind: "notifies", personIds: [MARCO], more: false }],
    });
  });
});

describe("classOf: pianificare e modificare", () => {
  const giuliaTask = (projectId = OLV, assigneeId: string | null = GIULIA): Task =>
    createTaskAs(GIULIA, { projectId, title: "Raccolta", assigneeId });

  it("una task di Giulia in OLV spostata a Marco con planTask: B, «Notifies Marco Bellini» (P9)", () => {
    const task = giuliaTask();
    expect(
      classOf(GIULIA, {
        fn: "planTask",
        args: { id: task.id, plan: { assigneeId: MARCO, week: null } },
      }),
    ).toEqual({ cls: "B", reasons: [{ kind: "notifies", personIds: [MARCO], more: false }] });
  });

  it("la stessa spostata solo di settimana, restando di Giulia: A", () => {
    const task = giuliaTask();
    expect(
      classOf(GIULIA, {
        fn: "planTask",
        args: { id: task.id, plan: { assigneeId: GIULIA, week: "2026-W46" } },
      }),
    ).toEqual(A);
  });

  it("una task di Marco spostata di settimana da Giulia avvisa Marco (planning.changed)", () => {
    const task = giuliaTask(OLV, MARCO);
    expect(
      classOf(GIULIA, {
        fn: "planTask",
        args: { id: task.id, plan: { assigneeId: MARCO, week: "2026-W46" } },
      }),
    ).toEqual({ cls: "B", reasons: [{ kind: "notifies", personIds: [MARCO], more: false }] });
  });

  it("updateTask della propria task a «done» con un'automazione su task_closed: B", async () => {
    const task = giuliaTask(MKX);
    const done = state.statuses.find((s) => s.projectId === MKX && s.family === "closed")!;
    const patch = { id: task.id, patch: { statusId: done.id } };
    expect(classOf(GIULIA, { fn: "updateTask", args: patch })).toEqual(A);
    await automationOn("task_closed", MKX);
    expect(classOf(GIULIA, { fn: "updateTask", args: patch })).toEqual({
      cls: "B",
      reasons: [{ kind: "automation", projectId: MKX, event: "task_closed" }],
    });
  });

  it("updateTask che riassegna a Marco: B con «Notifies Marco Bellini»", () => {
    const task = giuliaTask();
    expect(
      classOf(GIULIA, { fn: "updateTask", args: { id: task.id, patch: { assigneeId: MARCO } } }),
    ).toEqual({ cls: "B", reasons: [{ kind: "notifies", personIds: [MARCO], more: false }] });
  });

  it("updateTask di una task non assegnata a chi chiede, che non avvisa nessuno: A (ruling T4)", () => {
    // Contano solo avvisi e automazioni: di chi è la task non alza la classe.
    for (const assigneeId of [null, MARCO]) {
      const task = giuliaTask(OLV, assigneeId);
      expect(
        classOf(GIULIA, { fn: "updateTask", args: { id: task.id, patch: { title: "Altro" } } }),
      ).toEqual(A);
    }
  });

  it("una task che chi chiede non vede: nessun motivo che ne parli", () => {
    const hidden = state.tasks.find((t) => t.projectId === "prj-acq")!;
    expect(
      classOf(GIULIA, {
        fn: "planTask",
        args: { id: hidden.id, plan: { assigneeId: MARCO, week: null } },
      }),
    ).toEqual(A);
  });
});

describe("classOf: le altre voci", () => {
  it("addMember è C: avvisa la persona aggiunta (D4) e chi gestisce i membri (19 nov 2026), poi la riconferma; deleteTask è B e non si annulla", () => {
    expect(
      classOf(ROBERTA, {
        fn: "addMember",
        args: { projectId: OLV, personId: "p-laura", roleId: "role-developer" },
      }),
    ).toEqual({
      cls: "C",
      reasons: [
        { kind: "notifies", personIds: ["p-giulia", "p-laura"], more: false },
        { kind: "reauth" },
      ],
    });
    // Chi aggiunge sé stesso avvisa solo chi gestisce i membri; un progetto invisibile non dice niente.
    expect(
      classOf(ROBERTA, {
        fn: "addMember",
        args: { projectId: OLV, personId: ROBERTA, roleId: "role-developer" },
      }),
    ).toEqual({
      cls: "C",
      reasons: [{ kind: "notifies", personIds: ["p-giulia"], more: false }, { kind: "reauth" }],
    });
    expect(
      classOf(GIULIA, {
        fn: "addMember",
        args: { projectId: "prj-acq", personId: "p-luca", roleId: "role-developer" },
      }),
    ).toEqual({ cls: "C", reasons: [{ kind: "reauth" }] });
    expect(classOf(ROBERTA, { fn: "deleteTask", args: { id: "t-olv-1" } })).toEqual({
      cls: "B",
      reasons: [{ kind: "irreversible" }],
    });
  });

  it("le righe d'istanza: B, o C con la riconferma; registerPlugin e retryJob non si annullano", () => {
    for (const fn of ["setModel", "pauseQueue"] as const)
      expect(classOf(ROBERTA, { fn, args: {} }), fn).toEqual({ cls: "B", reasons: [] });
    expect(classOf(ROBERTA, { fn: "updatePluginRef", args: {} })).toEqual({
      cls: "C",
      reasons: [{ kind: "irreversible" }, { kind: "reauth" }],
    });
    // La classe segue la rotta (decisione del maintainer in F7): senza chiave, storage è B.
    expect(classOf(ROBERTA, { fn: "saveStorage", args: {} })).toEqual({ cls: "B", reasons: [] });
    // Anche con una chiave negli argomenti: la voce la rifiuta prima (invalid), non chiede il codice (review F7, M2).
    expect(classOf(ROBERTA, { fn: "saveStorage", args: { secretAccessKey: "x" } })).toEqual({
      cls: "B",
      reasons: [],
    });
    // Un webhook: B. L'URL (che vorrebbe la riconferma) da Claude non arriva (72, F7).
    const w = state.instance.webhooks[0]!;
    expect(classOf(ROBERTA, { fn: "updateWebhook", args: { id: w.id, enabled: false } })).toEqual({
      cls: "B",
      reasons: [],
    });
    expect(classOf(ROBERTA, { fn: "registerPlugin", args: {} })).toEqual({
      cls: "C",
      reasons: [{ kind: "irreversible" }, { kind: "reauth" }],
    });
    expect(classOf(ROBERTA, { fn: "retryJob", args: {} })).toEqual({
      cls: "B",
      reasons: [{ kind: "irreversible" }],
    });
  });

  it("setSubscription è A: è solo tuo", () => {
    expect(
      classOf(GIULIA, {
        fn: "setSubscription",
        args: { projectId: AUD, type: "task.created", app: true },
      }),
    ).toEqual(A);
  });

  it("una funzione fuori dal catalogo non è mai A", () => {
    expect(classOf(GIULIA, { fn: "recordDecision", args: {} }).cls).not.toBe("A");
  });
});

describe("classOfGroup", () => {
  it("la classe più alta, coi motivi di tutte e una sola riga «Notifies»", () => {
    expect(
      classOfGroup(GIULIA, [
        create({ projectId: MKX, assigneeId: GIULIA }),
        create({ projectId: OLV, assigneeId: MARCO }),
        create({ projectId: AUD, assigneeId: GIULIA }),
        { fn: "deleteTask", args: { id: "t-olv-1" } },
      ]),
    ).toEqual({
      cls: "B",
      reasons: [
        { kind: "notifies", personIds: [MARCO, MATTEO], more: false },
        { kind: "irreversible" },
      ],
    });
    expect(classOfGroup(GIULIA, [create({ projectId: MKX, assigneeId: GIULIA })])).toEqual(A);
  });
});

describe("R-G5: chi viene avvisato e chi chiede non vede", () => {
  /** Una persona che Giulia non vede, che però vede AUD (ne è membro solo lì). */
  function strangerInAud(): string {
    const seen = visiblePeopleFor(GIULIA);
    const stranger = PEOPLE.find((p) => !p.isClaude && !seen.has(p.id))!;
    expect(stranger).toBeDefined();
    state.projectsById.get(AUD)!.memberIds.push(stranger.id);
    return stranger.id;
  }

  it("wouldNotify non la nomina e accende `more`; chi chiede e Claude non ci sono", () => {
    const stranger = strangerInAud();
    expect(
      wouldNotify(GIULIA, {
        kind: "task.created_by_automation",
        projectId: AUD,
        mandatory: [
          { personId: stranger, reason: "assignee" },
          { personId: GIULIA, reason: "assignee" },
          { personId: CLAUDE, reason: "assignee" },
        ],
      }),
    ).toEqual({ personIds: [], more: true });
    expect(wouldNotify(GIULIA, { kind: "task.created", projectId: AUD })).toEqual({
      personIds: [MATTEO],
      more: false,
    });
    expect(wouldNotify(MATTEO, { kind: "task.created", projectId: AUD })).toEqual({
      personIds: [],
      more: false,
    });
  });

  it("una task assegnata a chi chi chiede non vede: B, senza il suo nome", () => {
    const stranger = strangerInAud();
    expect(classOf(GIULIA, create({ projectId: AUD, assigneeId: stranger }))).toEqual({
      cls: "B",
      reasons: [{ kind: "notifies", personIds: [MATTEO], more: true, projectId: AUD }],
    });
  });
});

describe("la doc di prodotto (11b, Task 8; decisione 3)", () => {
  const LAURA = "p-laura";
  const SARA = "p-sara";
  const ACQ = "prj-acq";
  const SIGN_IN = "pp-acq-sign-in";
  const update = {
    fn: "updateProductPage" as const,
    args: { pageId: SIGN_IN, source: { kind: "email", id: "mm-acq-signin-google" } },
  };
  const draw = {
    fn: "drawWireframe" as const,
    args: { pageId: "pp-acq-screens", afterId: null },
  };
  const follows = (personIds: string[]) => {
    state.productFollows = state.productFollows.filter((f) => f.pageId !== SIGN_IN);
    for (const personId of personIds)
      state.productFollows.push({ pageId: SIGN_IN, personId, since: "2026-11-01T00:00:00Z" });
  };
  const people = (c: ReturnType<typeof classOf>) =>
    (c.reasons[0] as Extract<ClassReason, { kind: "notifies" }>).personIds;

  it("«aggiorna la pagina» è B e dice chi segue la pagina e chi ha la riga accesa, meno chi chiede", () => {
    follows([LAURA, SARA]);
    const cls = classOf(LAURA, update);
    expect(cls.cls).toBe("B");
    // Sara segue (solo docs.view): sempre; Marco ha docs.edit, riga accesa di partenza.
    expect(people(cls)).toEqual(expect.arrayContaining([MARCO, SARA]));
    expect(people(cls)).not.toContain(LAURA);
  });

  it("senza seguaci avvisa chi ha la riga accesa (di partenza chi ha `docs.edit`): B", () => {
    follows([]);
    const cls = classOf(LAURA, update);
    expect(cls.cls).toBe("B");
    expect(cls.reasons[0]).toMatchObject({ kind: "notifies" });
    expect(people(cls)).toContain(MARCO);
    expect(people(cls)).not.toContain(LAURA);
  });

  it("chi chiede è l'unico destinatario: la ragione sparisce, la classe resta B (P39)", () => {
    follows([LAURA]);
    // Tutti gli altri hanno spento la riga di ACQ: resta solo chi chiede.
    for (const p of state.projectsById.get(ACQ)!.memberIds) {
      if (p === LAURA) continue;
      // Chi non può iscriversi (senza docs.view) non la riceve comunque.
      try {
        setSubscriptionAs(p, ACQ, "product_doc.updated", { app: false });
      } catch {
        /* non iscrivibile */
      }
    }
    expect(classOf(LAURA, update)).toEqual({ cls: "B", reasons: [] });
  });

  it("una pagina che chi chiede non legge non dice chi avviserebbe (R-G5)", () => {
    follows([LAURA, MARCO]);
    revokeProjectPermission(SARA, ACQ, "docs.view" as never);
    expect(classOf(SARA, update)).toEqual({ cls: "B", reasons: [] });
  });

  it("la prima versione e la bozza di schermata sono B: Claude si mette al lavoro, e chiede (area 11, F6-1 = a)", () => {
    const startsWork = { cls: "B", reasons: [{ kind: "startsWork" }] };
    expect(classOf(LAURA, { fn: "writeFirstVersion", args: { projectId: "prj-vrd", sources: [] } })).toEqual(startsWork);
    expect(classOf(LAURA, draw)).toEqual(startsWork);
    expect(classOfGroup(LAURA, [draw, update]).cls).toBe("B");
    // Gli inversi non si annullano a loro volta: B (il riquadro li esegue da «Undo»).
    for (const fn of ["undoFirstVersion", "undoProductUpdate", "deleteWireframe"] as const) {
      expect(classOf(LAURA, { fn, args: {} }).cls, fn).toBe("B");
    }
  });
});
