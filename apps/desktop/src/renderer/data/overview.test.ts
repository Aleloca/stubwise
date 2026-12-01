import { beforeEach, describe, expect, it } from "vitest";
import {
  applyActions,
  createMilestone,
  deleteMilestone,
  failNext,
  getBrief,
  getLatestBrief,
  listDecisionLog,
  listMilestones,
  listPortfolioActivity,
  listProjectPulses,
  listProjects,
  listTasks,
  listTimeline,
  projectPulse,
  recordDecision,
  resetApi,
  setDecisionSuperseded,
  setLatency,
  updateMilestone,
} from "./api";
import { supersedeCandidates } from "../domain/decisionLog";
import { BRIEFS } from "./seed/briefs";
import { DECISION_LOG } from "./seed/decisionLog";
import { setSessionPersonId } from "./session";
import { state } from "./store";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("cronologia di progetto (R-A2)", () => {
  it("unisce task, traguardi, decisioni, brief, report giornalieri e PR, dalla più recente", async () => {
    setSessionPersonId("p-roberta");
    const events = await listTimeline("prj-stw");
    const kinds = new Set(events.map((e) => e.kind));
    for (const k of [
      "task_opened",
      "task_closed",
      "milestone",
      "decision",
      "brief",
      "daily_report",
      "pr_opened",
      "pr_merged",
      "pr_closed",
    ]) {
      expect(kinds).toContain(k);
    }
    const ats = events.map((e) => e.at);
    expect([...ats].sort().reverse()).toEqual(ats);
  });

  it("un progetto invisibile non ha cronologia, registro né brief", async () => {
    setSessionPersonId("p-sara");
    expect(await listTimeline("prj-aud")).toEqual([]);
    expect(await listDecisionLog("prj-aud")).toEqual([]);
    expect(await getLatestBrief("prj-aud")).toBeNull();
  });
});

describe("brief e registro decisioni", () => {
  it("getLatestBrief dà l'ultimo brief, `null` se non ce n'è", async () => {
    setSessionPersonId("p-giulia");
    const latest = await getLatestBrief("prj-aud");
    const mine = BRIEFS.filter((b) => b.projectId === "prj-aud").map((b) => b.createdAt);
    expect(latest?.createdAt).toBe([...mine].sort().at(-1));
    expect(await getLatestBrief("prj-glt")).toBeNull();
  });

  it("getBrief apre anche un brief che non è l'ultimo; di un progetto invisibile, o ignoto: null, niente contenuto", async () => {
    setSessionPersonId("p-giulia");
    const old = await getBrief("brief-stw-2026-10-12");
    expect(old).toMatchObject({ id: "brief-stw-2026-10-12", projectId: "prj-stw", createdAt: "2026-10-12T07:00:00Z" });
    expect(old?.summary.length).toBeGreaterThan(0);
    expect(await getBrief("brief-mai-esistito")).toBeNull();
    // Sara non vede AUD (sopra: la sua cronologia è vuota): il brief di AUD non esce.
    setSessionPersonId("p-sara");
    expect(await getBrief("brief-aud-2026-10-12")).toBeNull();
  });

  it("nessuna voce del registro viene dall'AI: le sorgenti sono quelle dei fatti", () => {
    for (const d of DECISION_LOG) {
      expect(["ask_user", "plan_review", "pulse", "manual", "email"]).toContain(d.source);
    }
  });

  it("recordDecision: solo con decisions.record; la voce è manuale, di chi scrive, e supera l'altra", async () => {
    setSessionPersonId("p-giulia");
    // Su AUD Giulia è Contributor: niente decisions.record, e niente cambia.
    const before = state.decisionLog.length;
    await expect(recordDecision("prj-aud", { title: "X", decision: "Y" })).rejects.toThrow(
      "forbidden",
    );
    expect(state.decisionLog).toHaveLength(before);

    // Su MKX è Project Lead.
    const entry = await recordDecision("prj-mkx", {
      title: "  Keep one landing page  ",
      decision: "One page in two languages.",
      context: "",
      supersedesId: "dl-mkx-2",
    });
    expect(entry).toMatchObject({
      source: "manual",
      decidedById: "p-giulia",
      title: "Keep one landing page",
      context: null,
      supersededById: null,
    });
    const log = await listDecisionLog("prj-mkx");
    expect(log[0]!.id).toBe(entry.id);
    expect(log.find((d) => d.id === "dl-mkx-2")!.supersededById).toBe(entry.id);
  });

  it("recordDecision rifiuta titolo o decisione vuoti", async () => {
    setSessionPersonId("p-giulia");
    await expect(recordDecision("prj-mkx", { title: " ", decision: "x" })).rejects.toThrow(
      "invalid: title",
    );
    await expect(recordDecision("prj-mkx", { title: "x", decision: "" })).rejects.toThrow(
      "invalid: decision",
    );
  });
});

describe("setDecisionSuperseded", () => {
  const entry = (id: string) => state.decisionLog.find((d) => d.id === id)!;

  it("con decisions.record cambia e toglie il «superata da»", async () => {
    setSessionPersonId("p-giulia");
    const saved = await setDecisionSuperseded("dl-mkx-2", "dl-mkx-3");
    expect(saved.supersededById).toBe("dl-mkx-3");
    expect(entry("dl-mkx-2").supersededById).toBe("dl-mkx-3");
    await setDecisionSuperseded("dl-mkx-2", null);
    expect(entry("dl-mkx-2").supersededById).toBeNull();
  });

  it("senza decisions.record: forbidden, niente cambia", async () => {
    setSessionPersonId("p-giulia");
    await expect(setDecisionSuperseded("dl-aud-1", "dl-aud-5")).rejects.toThrow("forbidden");
    expect(entry("dl-aud-1").supersededById).toBeNull();
  });

  it("rifiuta sé stessa, un altro progetto e i giri", async () => {
    setSessionPersonId("p-giulia");
    await expect(setDecisionSuperseded("dl-mkx-2", "dl-mkx-2")).rejects.toThrow("invalid");
    await expect(setDecisionSuperseded("dl-mkx-2", "dl-aud-1")).rejects.toThrow("invalid");
    // dl-mkx-1 è superata da dl-mkx-3: dl-mkx-3 superata da dl-mkx-1 farebbe un giro.
    await expect(setDecisionSuperseded("dl-mkx-3", "dl-mkx-1")).rejects.toThrow("invalid: cycle");
    expect(entry("dl-mkx-3").supersededById).toBeNull();
    // Un giro più lungo: 2 → 3, poi 3 → … → 2.
    await setDecisionSuperseded("dl-mkx-2", "dl-mkx-3");
    await expect(setDecisionSuperseded("dl-mkx-3", "dl-mkx-2")).rejects.toThrow("invalid: cycle");
    await expect(setDecisionSuperseded("dl-mkx-nope", null)).rejects.toThrow("not_found");
  });

  it("supersedeCandidates esclude sé stessa e chi farebbe un giro", () => {
    const log = state.decisionLog.filter((d) => d.projectId === "prj-mkx");
    const ids = supersedeCandidates(log, "dl-mkx-3").map((d) => d.id);
    expect(ids).not.toContain("dl-mkx-3");
    expect(ids).not.toContain("dl-mkx-1");
    expect(ids).toContain("dl-mkx-2");
  });

  it("una scrittura rifiutata dal simulatore non tocca niente", async () => {
    setSessionPersonId("p-giulia");
    failNext("setDecisionSuperseded");
    await expect(setDecisionSuperseded("dl-mkx-2", "dl-mkx-3")).rejects.toThrow();
    expect(entry("dl-mkx-2").supersededById).toBeNull();
  });
});

describe("traguardi (R-A6)", () => {
  it("crea, modifica, chiude e riapre con tickets.edit; senza, forbidden", async () => {
    setSessionPersonId("p-giulia");
    await expect(createMilestone("prj-aud", { name: "Nope" })).rejects.toThrow("forbidden");

    const m = await createMilestone("prj-mkx", { name: " Summer ", dueDate: "2026-12-01" });
    expect(m).toMatchObject({ name: "Summer", dueDate: "2026-12-01", closed: false });
    const edited = await updateMilestone(m.id, { name: "Summer sale", dueDate: null });
    expect(edited).toMatchObject({ name: "Summer sale", dueDate: null });
    expect((await updateMilestone(m.id, { closed: true })).closed).toBe(true);
    expect((await updateMilestone(m.id, { closed: false })).closed).toBe(false);
    await expect(updateMilestone(m.id, { name: "" })).rejects.toThrow("invalid: name");
  });

  it("un nome già usato nel progetto è `milestone_exists` (409 sul server), mai un doppione; le maiuscole contano", async () => {
    setSessionPersonId("p-giulia");
    await createMilestone("prj-mkx", { name: "Summer" });
    const count = () => state.milestones.filter((m) => m.projectId === "prj-mkx" && m.name === "Summer").length;
    await expect(createMilestone("prj-mkx", { name: " Summer " })).rejects.toThrow("milestone_exists");
    expect(count()).toBe(1);
    // Come `createMilestone` di `@stubwise/db`: confronto esatto, e per progetto.
    expect((await createMilestone("prj-mkx", { name: "summer" })).name).toBe("summer");
    expect((await createMilestone("prj-olv", { name: "Summer" })).projectId).toBe("prj-olv");
  });

  it("RINOMINARE su un nome già usato nel progetto è `milestone_exists` (409 sul server); il proprio nome e un nome libero passano", async () => {
    setSessionPersonId("p-giulia");
    const spring = state.milestones.find((m) => m.projectId === "prj-mkx" && m.name === "Spring campaign")!;
    const showroom = state.milestones.find((m) => m.projectId === "prj-mkx" && m.name === "Showroom event")!;
    await expect(updateMilestone(showroom.id, { name: " Spring campaign " })).rejects.toThrow("milestone_exists");
    expect(state.milestones.find((m) => m.id === showroom.id)!.name).toBe("Showroom event");
    expect((await updateMilestone(spring.id, { name: "Spring campaign" })).name).toBe("Spring campaign");
    expect((await updateMilestone(showroom.id, { name: "Showroom night" })).name).toBe("Showroom night");
  });

  it("da Claude (fuori dalle proposte della posta) il doppione è un conflitto, come il catalogo del server", async () => {
    setSessionPersonId("p-giulia");
    await createMilestone("prj-mkx", { name: "Summer" });
    const applied = applyActions("p-giulia", [
      { fn: "createMilestone", args: { projectId: "prj-mkx", name: "Summer" }, summary: "Milestone" },
    ]);
    expect(applied).toMatchObject({ ok: false, index: 0, code: "conflict" });
    expect(state.milestones.filter((m) => m.projectId === "prj-mkx" && m.name === "Summer")).toHaveLength(1);
  });

  it("eliminare un traguardo lascia le sue task, senza traguardo", async () => {
    setSessionPersonId("p-giulia");
    const ids = (await listTasks({ milestoneIds: ["ms-mkx-1"] })).map((x) => x.id);
    expect(ids.length).toBeGreaterThan(0);
    await deleteMilestone("ms-mkx-1");
    expect((await listMilestones("prj-mkx")).some((x) => x.id === "ms-mkx-1")).toBe(false);
    for (const id of ids) expect(state.tasksById.get(id)!.milestoneId).toBeNull();
  });

  it("una scrittura rifiutata dal simulatore non tocca niente", async () => {
    setSessionPersonId("p-giulia");
    failNext("deleteMilestone");
    await expect(deleteMilestone("ms-mkx-1")).rejects.toThrow();
    expect(state.milestones.some((x) => x.id === "ms-mkx-1")).toBe(true);
  });
});

describe("portafoglio (R-A7)", () => {
  it("listPortfolioActivity: le voci di cronologia dei soli progetti visibili, già successe, dalla più recente", async () => {
    setSessionPersonId("p-sara");
    const visible = new Set((await listProjects()).map((p) => p.id));
    const events = await listPortfolioActivity();
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => visible.has(e.projectId))).toBe(true);
    expect(events.some((e) => e.projectId === "prj-aud")).toBe(false);
    expect(events.every((e) => e.at.slice(0, 10) <= "2026-10-23")).toBe(true);
    const ats = events.map((e) => e.at);
    expect(ats).toEqual([...ats].sort().reverse());
    // Le stesse voci della cronologia del progetto.
    const stw = (await listTimeline("prj-stw")).filter((e) => e.at.slice(0, 10) <= "2026-10-23");
    expect(events.filter((e) => e.projectId === "prj-stw").length).toBe(stw.length);
  });

  it("listProjectPulses: lo stesso polso di projectPulse, per ogni progetto visibile", async () => {
    setSessionPersonId("p-giulia");
    const pulses = await listProjectPulses();
    expect(pulses.length).toBe((await listProjects()).length);
    const mkx = pulses.find((p) => p.projectId === "prj-mkx")!;
    expect(mkx).toEqual(await projectPulse("prj-mkx"));
  });
});
