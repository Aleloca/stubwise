import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations as automationsApi, resetApi, setLatency } from "../../../data/api";
import { setSessionPersonId } from "../../../data/session";
import { state } from "../../../data/store";
import type { Step } from "../../../data/types";
import { resetViewerGrants } from "../../../data/viewer";
import { DOCKED_PANEL_QUERY } from "../../../layout/useDetailPanel";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";
import { setMatchMedia } from "../../../test/setup";

// Wilco 4.1 nel costruttore: l'inizio «traguardo creato» e i dettagli di
// «Crea task» (nome dei dati, tipo, date relative, valori dei campi).

const GIULIA = "p-giulia";
const settle = () => act(() => new Promise((r) => setTimeout(r, 500)));

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
});
afterEach(() => {
  resetViewerGrants();
  clearToasts();
});

const step: Step = {
  id: "fase",
  kind: "createTask",
  title: "Budget",
  description: "",
  assignee: null,
  dueInDays: null,
  project: { mode: "own" },
  milestoneRef: null,
  approval: { mode: "auto" },
};

describe("Wilco 4.1 nel costruttore", () => {
  it("«Crea task» da un traguardo creato: tipo, scadenza dalla data del traguardo, un valore del campo; la bozza li salva", async () => {
    setSessionPersonId(GIULIA);
    const a = await automationsApi.createAutomation({
      name: "Prodotto",
      projectId: "prj-mkx",
      flow: { trigger: { kind: "stubwise", event: "milestone_created" }, steps: [step], titleTemplate: "{{traguardo.nome}}" },
    });
    renderRoute(`/automations/${a.code}/edit?step=fase`, GIULIA);
    await screen.findByRole("tree");
    // Quattro dati del traguardo e i quattro campi del gruppo dei traguardi di MKX.
    expect(screen.getByRole("tree")).toHaveTextContent("When a milestone is created in MKX8 pieces of data available");
    const details = await screen.findByRole("region", { name: "Task details" });
    fireEvent.change(within(details).getByRole("combobox", { name: "Task type" }), { target: { value: "ptt-mkx-brief" } });
    fireEvent.change(within(details).getByRole("combobox", { name: "Due" }), { target: { value: "traguardo.data" } });
    fireEvent.change(await within(details).findByRole("spinbutton", { name: "Days after for Due" }), { target: { value: "7" } });
    fireEvent.change(within(details).getByLabelText("Budget"), { target: { value: "1200" } });
    await settle();
    const saved = state.automations.find((x) => x.id === a.id)!.versions.at(-1)!.flow.steps[0] as Extract<Step, { kind: "createTask" }>;
    expect(saved).toMatchObject({ taskTypeId: "ptt-mkx-brief", dueDate: { from: "traguardo.data", days: 7 }, fields: [{ key: "budget", value: "1200" }] });
  });
});
