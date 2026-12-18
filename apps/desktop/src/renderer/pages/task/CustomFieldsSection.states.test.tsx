import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomFieldDraftView, CustomFieldGroup, CustomFieldValueView } from "../../data/model";
import type { Task } from "../../data/types";
import { renderWithData } from "../../test/renderWithData";
import { CustomFieldsSection } from "./CustomFieldsSection";

// Gli stati della sezione dei campi (review della #217): caricamento ed errore
// col riprova (K3), Conferma e Scarta fermi mentre si decide (K4), i decimali
// del valore (K5), il link solo se http(s) (K8), «obbligatorio» per chi legge
// con lo screen reader (K9), le bozze solo dei campi che la vista dice (K11).
// In un file a parte perché simula il modulo delle query.

const G = "cfg-x";
const group: CustomFieldGroup = {
  id: G,
  projectId: "prj-x",
  name: "Budget",
  appliesTo: "task_type",
  taskTypeId: "ptt-x",
  position: 1,
  archivedAt: null,
  createdAt: "2026-12-14T09:00:00Z",
  fields: [
    { id: "f-num", groupId: G, key: "pezzi", label: "Pieces", type: "number", required: true, config: { decimals: 0 }, position: 1, archivedAt: null, createdAt: "2026-12-14T09:00:00Z" },
    { id: "f-link", groupId: G, key: "sito", label: "Site", type: "link", required: false, config: {}, position: 2, archivedAt: null, createdAt: "2026-12-14T09:00:00Z" },
    { id: "f-text", groupId: G, key: "note", label: "Note", type: "text", required: false, config: {}, position: 3, archivedAt: null, createdAt: "2026-12-14T09:00:00Z" },
  ],
};
const task = { id: "t-x", code: "X-1", projectId: "prj-x", type: "activity", taskTypeId: "ptt-x" } as Task;
const value = (fieldId: string, key: string, v: CustomFieldValueView["value"], draft = false): CustomFieldValueView => ({
  fieldId,
  key,
  value: v,
  rows: null,
  updatedAt: "2026-12-14T09:00:00Z",
  updatedById: null,
  draft: draft ? { byId: null, at: "2026-12-14T09:00:00Z" } : null,
});
const draftOf = (fieldId: string, key: string, v: CustomFieldDraftView["value"]): CustomFieldDraftView => ({
  fieldId,
  key,
  value: v,
  rows: null,
  meta: { sources: [{ url: "javascript:alert(1)", title: "Bad source" }], estimate: false, note: null, provider: null },
  byId: null,
  at: "2026-12-14T09:00:00Z",
});

const mock = vi.hoisted(() => ({
  values: null as unknown,
  drafts: null as unknown,
  pending: false,
  refetch: vi.fn(),
}));

vi.mock("../../data/queries/projectSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/queries/projectSettings")>();
  const write = () => ({ isPending: mock.pending, mutateAsync: vi.fn() });
  return {
    ...actual,
    useCustomFields: () => ({ data: { ok: true, groups: [group] }, isPending: false, refetch: vi.fn() }),
    useTaskFieldValues: () => mock.values,
    useTaskFieldDrafts: () => mock.drafts,
    useTaskFieldWrites: () => ({ set: write(), confirm: write(), discard: write() }),
  };
});

beforeEach(() => {
  mock.pending = false;
  mock.drafts = { data: { ok: true, drafts: [] }, isError: false, refetch: mock.refetch };
  mock.values = { data: { ok: true, values: [] }, isPending: false, isError: false, refetch: mock.refetch };
});

describe("la sezione dei campi: stati", () => {
  it("K3: in caricamento lo dice, senza campi né Modifica", () => {
    mock.values = { data: undefined, isPending: true, isError: false, refetch: mock.refetch };
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    expect(screen.getByText("Loading the fields…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
  });

  it("K3: un errore di lettura si dice, con Riprova", async () => {
    mock.values = { data: undefined, isPending: false, isError: true, refetch: mock.refetch };
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load the fields.");
    within(alert).getByRole("button", { name: "Retry" }).click();
    expect(mock.refetch).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
  });

  it("K5, K8, K9: i decimali del valore, un link non http come testo, «obbligatorio» letto", () => {
    mock.values = {
      data: { ok: true, values: [value("f-num", "pezzi", 1.25), value("f-link", "sito", "ftp://example.com/x")] },
      isPending: false,
      isError: false,
      refetch: mock.refetch,
    };
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    const list = screen.getByRole("list", { name: "Budget" });
    expect(within(list).getByRole("listitem", { name: "Pieces" })).toHaveTextContent("1.25");
    expect(within(list).getByRole("listitem", { name: "Pieces" })).toHaveTextContent("(required)");
    const site = within(list).getByRole("listitem", { name: "Site" });
    expect(within(site).queryByRole("link")).toBeNull();
    expect(site).toHaveTextContent("ftp://example.com/x");
  });

  it("K11 e K4: solo le bozze che la vista dice; mentre si decide, Conferma e Scarta sono fermi; una fonte non http è testo", () => {
    mock.values = { data: { ok: true, values: [value("f-text", "note", "a", true)] }, isPending: false, isError: false, refetch: mock.refetch };
    mock.drafts = { data: { ok: true, drafts: [draftOf("f-text", "note", "b"), draftOf("f-link", "sito", "https://old.example")] }, isError: false, refetch: mock.refetch };
    mock.pending = true;
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    const list = screen.getByRole("list", { name: "Budget" });
    expect(within(within(list).getByRole("listitem", { name: "Site" })).queryByText(/Claude's draft/)).toBeNull();
    const note = within(list).getByRole("listitem", { name: "Note" });
    expect(within(note).getByRole("button", { name: "Confirm Claude's draft for Note" })).toBeDisabled();
    expect(within(note).getByRole("button", { name: "Discard Claude's draft for Note" })).toBeDisabled();
    expect(within(note).queryByRole("link", { name: "Bad source" })).toBeNull();
    expect(note).toHaveTextContent("Bad source");
  });

  it("N2: con due bozze nel gruppo, anche «Conferma tutte» è ferma mentre si decide", () => {
    mock.values = {
      data: { ok: true, values: [value("f-text", "note", "a", true), value("f-num", "pezzi", 1, true)] },
      isPending: false,
      isError: false,
      refetch: mock.refetch,
    };
    mock.drafts = { data: { ok: true, drafts: [draftOf("f-text", "note", "b"), draftOf("f-num", "pezzi", 2)] }, isError: false, refetch: mock.refetch };
    mock.pending = true;
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    expect(screen.getByRole("button", { name: "Confirm all drafts" })).toBeDisabled();
  });

  it("K3: se fallisce solo la lettura delle bozze, il campo col segnale lo dice, con Riprova", () => {
    mock.values = { data: { ok: true, values: [value("f-text", "note", "a", true)] }, isPending: false, isError: false, refetch: mock.refetch };
    mock.drafts = { data: undefined, isError: true, refetch: mock.refetch };
    renderWithData(<CustomFieldsSection task={task} canEdit />);
    const note = within(screen.getByRole("list", { name: "Budget" })).getByRole("listitem", { name: "Note" });
    const alert = within(note).getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load the draft.");
    mock.refetch.mockClear();
    within(alert).getByRole("button", { name: "Retry" }).click();
    expect(mock.refetch).toHaveBeenCalled();
    expect(within(within(screen.getByRole("list", { name: "Budget" })).getByRole("listitem", { name: "Site" })).queryByRole("alert")).toBeNull();
  });
});
