import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

// Sviluppo prodotti, fetta 4.1 nel costruttore: l'inizio «traguardo creato» e i dettagli di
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

describe("Sviluppo prodotti, fetta 4.1 nel costruttore", () => {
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
    fireEvent.change(within(details).getByRole("combobox", { name: "Due date" }), { target: { value: "traguardo.data" } });
    fireEvent.change(await within(details).findByRole("textbox", { name: "Days after for Due date" }), { target: { value: "7" } });
    fireEvent.change(within(details).getByLabelText("Budget"), { target: { value: "1200" } });
    await settle();
    const saved = state.automations.find((x) => x.id === a.id)!.versions.at(-1)!.flow.steps[0] as Extract<Step, { kind: "createTask" }>;
    expect(saved).toMatchObject({ taskTypeId: "ptt-mkx-brief", dueDate: { from: "traguardo.data", days: 7 }, fields: [{ key: "budget", value: "1200" }] });
  });

  it("review D2: un gettone di un campo del progetto ({{traguardo.campi.owner}}) non resta barrato dopo il caricamento", async () => {
    setSessionPersonId(GIULIA);
    const a = await automationsApi.createAutomation({
      name: "Gettoni",
      projectId: "prj-mkx",
      flow: { trigger: { kind: "stubwise", event: "milestone_created" }, steps: [{ ...step, title: "Per {{traguardo.campi.owner}}" }], titleTemplate: "{{traguardo.nome}}" },
    });
    renderRoute(`/automations/${a.code}/edit`, GIULIA);
    await screen.findByRole("tree");
    const token = () => document.querySelector<HTMLElement>('[data-tree-row="fase"] [data-token="traguardo.campi.owner"]');
    await waitFor(() => expect(token()).not.toBeNull());
    await waitFor(() => expect(token()).not.toHaveAttribute("data-unavailable"));
    expect(document.querySelector("[data-problem-count]")).toBeNull();
  });

  it("review D3/B7: «Nome per i passi dopo» dice perché un nome non va; fuori dal progetto `own` niente tipo né valori", async () => {
    setSessionPersonId(GIULIA);
    const a = await automationsApi.createAutomation({
      name: "Nomi",
      projectId: "prj-mkx",
      flow: { trigger: { kind: "stubwise", event: "milestone_created" }, steps: [{ ...step, as: "traguardo" }], titleTemplate: "x" },
    });
    renderRoute(`/automations/${a.code}/edit?step=fase`, GIULIA);
    const name = await screen.findByRole("textbox", { name: "Name for later steps" });
    await waitFor(() => expect(name).toHaveAccessibleDescription("“traguardo” is already data of the start: pick another name."));
    expect(screen.getByRole("combobox", { name: "Task type" })).toBeInTheDocument();
  });

  async function openStep(flowSteps: Step[], trigger: "milestone_created" | "task_created" = "milestone_created", stepId = "fase") {
    setSessionPersonId(GIULIA);
    const a = await automationsApi.createAutomation({ name: `R ${Math.random()}`, projectId: "prj-mkx", flow: { trigger: { kind: "stubwise", event: trigger }, steps: flowSteps, titleTemplate: "x" } });
    renderRoute(`/automations/${a.code}/edit?step=${stepId}`, GIULIA);
    const details = await screen.findByRole("region", { name: "Task details" });
    const saved = () => state.automations.find((x) => x.id === a.id)!.versions.at(-1)!.flow;
    return { a, details, saved };
  }
  const named = (id: string, over: Partial<Extract<Step, { kind: "createTask" }>> = {}): Step => ({ ...step, id, ...over }) as Step;

  it("review D3: passare a un progetto fisso toglie tipo, valori e azienda fissa, e nasconde i loro campi", async () => {
    const { details, saved } = await openStep([named("fase", { taskTypeId: "ptt-mkx-brief", clientId: "pcl-mkx-vetreria", fields: [{ key: "budget", value: "3" }] })]);
    expect(within(details).getByRole("combobox", { name: "Task type" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Always this project/ }));
    await settle();
    expect(saved().steps[0]).toMatchObject({ taskTypeId: null, clientId: null, fields: [] });
    expect(within(screen.getByRole("region", { name: "Task details" })).queryByRole("combobox", { name: "Task type" })).toBeNull();
  });

  it("review D8: con una scadenza da una regola «Due» (giorni dopo) non c'è", async () => {
    await openStep([named("fase", { dueDate: { from: "traguardo.data", days: 3 } })]);
    expect(screen.queryByRole("radiogroup", { name: "Due" })).toBeNull();
    expect(screen.queryByText("Days after it's created")).toBeNull();
  });

  it("review D9: i giorni si scrivono negativi, vuoti a metà, e al blur tornano al valore salvato", async () => {
    const { details, saved } = await openStep([named("fase", { startDate: { from: "traguardo.data", days: 2 } })]);
    const days = within(details).getByRole("textbox", { name: "Days after for Start date" });
    fireEvent.change(days, { target: { value: "-3" } });
    await settle();
    expect(saved().steps[0]).toMatchObject({ startDate: { days: -3 } });
    fireEvent.change(days, { target: { value: "" } });
    expect(days).toHaveValue("");
    fireEvent.change(days, { target: { value: "3-" } });
    fireEvent.blur(days);
    expect(days).toHaveValue("-3");
  });

  it("review D10 e D14: il padre si sceglie fra i dati che sono task per provenienza, con l'etichetta inglese", async () => {
    const { details } = await openStep([named("prima", { as: "fase1" }), named("fase")], "task_created");
    const parent = within(details).getByRole("combobox", { name: "Parent task" });
    const options = within(parent).getAllByRole("option").map((o) => [(o as HTMLOptionElement).value, o.textContent]);
    expect(options.map(([v]) => v)).toEqual(["", "task.id", "fase1.id"]);
    // D14: il dato dell'inizio con la sua etichetta in inglese, non la chiave né l'italiano.
    expect(options[1]![1]).toContain("Task id");
  });

  it("review D6: nel filtro un tipo di task si sceglie per nome e il dato tiene l'id", async () => {
    setSessionPersonId(GIULIA);
    const a = await automationsApi.createAutomation({
      name: "Filtro",
      projectId: "prj-mkx",
      flow: { trigger: { kind: "stubwise", event: "task_created", filter: { left: { ref: "task.tipo.id" }, op: "is", right: { value: "" } } }, steps: [step], titleTemplate: "x" },
    });
    renderRoute(`/automations/${a.code}/edit?step=trigger`, GIULIA);
    const value = await screen.findByRole("combobox", { name: "Value" });
    expect(within(value).getByRole("option", { name: "Brief" })).toBeInTheDocument();
    fireEvent.change(value, { target: { value: "ptt-mkx-brief" } });
    await settle();
    const flow = state.automations.find((x) => x.id === a.id)!.versions.at(-1)!.flow;
    expect(flow.trigger).toMatchObject({ filter: { all: [{ left: { ref: "task.tipo.id" }, op: "is", right: { value: "ptt-mkx-brief" } }] } });
  });
});

