import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import type { ActivityEntry } from "../../data/types";
import i18n, { setLanguage } from "../../i18n";
import { renderWithData } from "../../test/renderWithData";
import { ActivityFeed } from "./ActivityFeed";

// Le chiusure automatiche nella storia della task (design 2026-11-30, §5): il
// cambio di stato di una chiusura dice perché, senza autore se è automatica
// («Stubwise»); quello di «Riapri» lo dice, con chi ha riaperto. Seme: MKX-1
// di Giulia, chiusa da sola da una mail del thread.

const GIULIA = "p-giulia";

beforeEach(() => {
  setLatency(0);
  resetApi();
});
afterEach(async () => {
  resetApi();
  await i18n.changeLanguage("en");
});

const task = () => state.tasksById.get("t-mkx-1")!;

const closureRows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-activity="field_change"][data-closure]')].map((el) => ({
    action: el.dataset.closure,
    text: (el.querySelector("p")?.textContent ?? "").replace(/\s+/g, " "),
  }));

function push(entry: Partial<ActivityEntry> & Pick<ActivityEntry, "id" | "closure">) {
  state.activity.push({
    taskId: task().id,
    kind: "field_change",
    authorId: GIULIA,
    at: "2026-11-30T09:00:00Z",
    field: "status",
    from: "Done",
    to: "In progress",
    ...entry,
  });
}

describe("la storia di una task chiusa da una chiusura", () => {
  it("la chiusura automatica dalla posta: Stubwise, e il perché", async () => {
    renderWithData(<ActivityFeed task={task()} canComment />, { personId: GIULIA });
    await waitFor(() => expect(closureRows()).toHaveLength(1));
    const [row] = closureRows();
    expect(row!.action).toBe("closed");
    expect(row!.text).toMatch(/^Stubwise · status: .+ → .+ · closed on its own: an email in the thread says it is done$/);
  });

  it("confermata da un rilascio e poi riaperta: il codice del rilascio, e «riaperta» con chi l'ha fatto", async () => {
    state.activity = state.activity.filter((e) => !e.closure);
    push({
      id: "act-confirmed",
      at: "2026-11-29T09:00:00Z",
      from: "In progress",
      to: "Done",
      closure: { closureId: "c1", action: "closed", source: "release", auto: false, releaseCode: "MKX-V2" },
    });
    push({ id: "act-reopened", closure: { closureId: "c1", action: "reopened", source: "release", auto: false, releaseCode: "MKX-V2" } });
    renderWithData(<ActivityFeed task={task()} canComment />, { personId: GIULIA });
    await waitFor(() => expect(closureRows()).toHaveLength(2));
    const [closed, reopened] = closureRows();
    expect(closed!.text).toContain("· closed because release MKX-V2 solves it");
    expect(reopened).toMatchObject({ action: "reopened" });
    expect(reopened!.text).toMatch(/^Giulia Ferri · status: Done → In progress · reopened: the closure was undone$/);
  });

  it("confermata da una card del controllo delle voci aperte: il perché con la prova breve", async () => {
    state.activity = state.activity.filter((e) => !e.closure);
    push({ id: "act-backfill", closure: { closureId: "c2", action: "closed", source: "backfill", auto: false, releaseCode: null, evidence: { kind: "commit", sha: "4f9c2e1" } } });
    renderWithData(<ActivityFeed task={task()} canComment />, { personId: GIULIA });
    await waitFor(() => expect(closureRows()).toHaveLength(1));
    expect(closureRows()[0]!.text).toContain("· closed because the open items check found it done: commit 4f9c2e1");
  });

  it("in italiano", async () => {
    await setLanguage("it");
    renderWithData(<ActivityFeed task={task()} canComment />, { personId: GIULIA });
    await waitFor(() => expect(closureRows()).toHaveLength(1));
    expect(closureRows()[0]!.text).toContain("· chiusa da sola: una mail del thread dice che è fatta");
  });
});
