import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../data/api";
import { PROJECT_STATUSES } from "../data/seed/statuses";
import type { FilterCriteria } from "../data/types";
import { renderWithData } from "../test/renderWithData";
import { FilterBar } from "./FilterBar";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

function Harness({
  initial,
  lockedProjectId,
  onChange,
}: {
  initial: FilterCriteria;
  lockedProjectId?: string;
  onChange?: (c: FilterCriteria) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <FilterBar
      value={value}
      lockedProjectId={lockedProjectId}
      onChange={(c) => {
        setValue(c);
        onChange?.(c);
      }}
    />
  );
}

const mkxStatuses = PROJECT_STATUSES.filter((s) => s.projectId === "prj-mkx");

async function openStatusMenu() {
  await userEvent.click(await screen.findByRole("button", { name: /^Status/ }));
  return screen.findByRole("menu", { name: "Status" });
}

describe("FilterBar", () => {
  it("il chip dello stato nomina la scelta: «Open» per le due famiglie aperte, altrimenti l'elenco", async () => {
    const { unmount } = renderWithData(<Harness initial={{ families: ["todo", "active"] }} />);
    expect(await screen.findByRole("button", { name: /^Status: Open/ })).toBeInTheDocument();
    unmount();
    renderWithData(<Harness initial={{ families: ["todo", "closed"] }} />);
    expect(await screen.findByRole("button", { name: /^Status: To do, Closed/ })).toBeInTheDocument();
    expect(screen.queryByText(/\+1/)).toBeNull();
  });

  it("con due progetti offre solo le famiglie, non gli stati precisi", async () => {
    renderWithData(<Harness initial={{ projectIds: ["prj-mkx", "prj-aud"] }} />);
    const menu = await openStatusMenu();
    expect(within(menu).getByRole("menuitemcheckbox", { name: "In progress" })).toBeInTheDocument();
    for (const s of mkxStatuses) {
      expect(within(menu).queryByRole("menuitemcheckbox", { name: s.name })).toBeNull();
    }
  });

  it("con un progetto bloccato offre anche gli stati precisi di quel progetto", async () => {
    renderWithData(<Harness initial={{}} lockedProjectId="prj-mkx" />);
    const menu = await openStatusMenu();
    for (const s of mkxStatuses) {
      expect(
        await within(menu).findByRole("menuitemcheckbox", { name: s.name }),
      ).toBeInTheDocument();
    }
  });

  it("scegliere una famiglia cambia i criteri; Esc chiude il menu e non arriva oltre", async () => {
    const onChange = vi.fn();
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    renderWithData(<Harness initial={{}} lockedProjectId="prj-mkx" onChange={onChange} />);
    const menu = await openStatusMenu();
    await userEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "In progress" }));
    expect(onChange).toHaveBeenLastCalledWith({ families: ["active"] });
    expect(within(menu).getByRole("menuitemcheckbox", { name: "In progress" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    const esc = outer.mock.calls.map(([e]) => e as KeyboardEvent).find((e) => e.key === "Escape");
    expect(esc?.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Status/ })).toHaveFocus(),
    );
    window.removeEventListener("keydown", outer);
  });

  it("con un progetto bloccato non c'è il criterio progetto; «Clear» svuota i criteri", async () => {
    const onChange = vi.fn();
    renderWithData(
      <Harness initial={{ families: ["todo"] }} lockedProjectId="prj-mkx" onChange={onChange} />,
    );
    await screen.findByRole("button", { name: /^Status/ });
    expect(screen.queryByRole("button", { name: /^Project/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("tipo e priorità si aggiungono da «+ Filter» e scrivono i criteri", async () => {
    const onChange = vi.fn();
    renderWithData(<Harness initial={{}} lockedProjectId="prj-mkx" onChange={onChange} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Type" }));
    const types = await screen.findByRole("menu", { name: "Type" });
    await userEvent.click(within(types).getByRole("menuitemcheckbox", { name: "Bug" }));
    expect(onChange).toHaveBeenLastCalledWith({ types: ["bug"] });
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: /^Type: ?Bug/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Priority" }));
    const priorities = await screen.findByRole("menu", { name: "Priority" });
    await userEvent.click(within(priorities).getByRole("menuitemcheckbox", { name: /Urgent/ }));
    expect(onChange).toHaveBeenLastCalledWith({ types: ["bug"], priorities: ["urgent"] });
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Remove the Type filter" }));
    expect(onChange).toHaveBeenLastCalledWith({ priorities: ["urgent"] });
  });

  it("togliere i progetti fino a più di uno toglie gli stati precisi scelti", async () => {
    const onChange = vi.fn();
    renderWithData(
      <Harness
        initial={{ projectIds: ["prj-mkx"], statusIds: [mkxStatuses[0]!.id] }}
        onChange={onChange}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: /^Project/ }));
    const menu = await screen.findByRole("menu", { name: "Project" });
    await userEvent.click(await within(menu).findByRole("menuitemcheckbox", { name: /^AUD/ }));
    expect(onChange).toHaveBeenLastCalledWith({ projectIds: ["prj-mkx", "prj-aud"] });
  });
});

describe("FilterBar: cliente di progetto (4 dic 2026)", () => {
  it("con un progetto: «Client» offre «No client» e i clienti vivi; scegliere «No client» scrive `none`", async () => {
    const onChange = vi.fn();
    renderWithData(<Harness initial={{}} lockedProjectId="prj-aud" onChange={onChange} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Company" }));
    const menu = await screen.findByRole("menu", { name: /Company/ });
    expect(await within(menu).findByRole("menuitemcheckbox", { name: "Acme Srl" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitemcheckbox", { name: /Borsa/ })).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "No company" }));
    expect(onChange).toHaveBeenLastCalledWith({ clientIds: ["none"] });
  });

  it("Sviluppo prodotti, fetta 3: nello stesso chip il ruolo dell'azienda; scegliere «Supplier» scrive `clientRoles`", async () => {
    const onChange = vi.fn();
    renderWithData(<Harness initial={{}} lockedProjectId="prj-mkx" onChange={onChange} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Company" }));
    const menu = await screen.findByRole("menu", { name: /Company/ });
    await userEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Supplier" }));
    expect(onChange).toHaveBeenLastCalledWith({ clientRoles: ["supplier"] });
  });

  it("review della #221, D9: il riepilogo separa ruoli e aziende («Supplier · Vetreria Nord»)", async () => {
    renderWithData(<Harness initial={{ clientRoles: ["supplier"], clientIds: ["pcl-mkx-vetreria"] }} lockedProjectId="prj-mkx" />);
    expect(await screen.findByRole("button", { name: /Supplier · Vetreria Nord/ })).toBeInTheDocument();
  });

  it("con più progetti il criterio non c'è (i clienti sono di un progetto)", async () => {
    renderWithData(<Harness initial={{ projectIds: ["prj-aud", "prj-mkx"] }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    expect(screen.queryByRole("menuitem", { name: "Company" })).toBeNull();
  });
});

describe("FilterBar: tipo di task del progetto (Sviluppo prodotti, fetta 1a, D7)", () => {
  it("con un progetto: «Type» offre anche «No task type» e i tipi, l'archiviato con l'etichetta", async () => {
    const onChange = vi.fn();
    renderWithData(<Harness initial={{}} lockedProjectId="prj-mkx" onChange={onChange} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Type" }));
    const menu = await screen.findByRole("menu", { name: /Type/ });
    expect(await within(menu).findByRole("menuitemcheckbox", { name: "Print (archived)" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Creative" }));
    expect(onChange).toHaveBeenLastCalledWith({ taskTypeIds: ["ptt-mkx-creative"] });
  });

  it("con più progetti restano solo bug, funzionalità e attività", async () => {
    renderWithData(<Harness initial={{ projectIds: ["prj-aud", "prj-mkx"] }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a filter" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Type" }));
    const menu = await screen.findByRole("menu", { name: /Type/ });
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Bug" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitemcheckbox", { name: "Creative" })).toBeNull();
  });
});

describe("FilterBar: il tipo di progetto non resta attivo su più progetti (review della #215)", () => {
  it("aggiungendo un secondo progetto `taskTypeIds` si toglie, il tipo base resta", async () => {
    const onChange = vi.fn();
    renderWithData(<Harness initial={{ projectIds: ["prj-mkx"], types: ["bug"], taskTypeIds: ["ptt-mkx-brief"] }} onChange={onChange} />);
    await userEvent.click(await screen.findByRole("button", { name: /^Project/ }));
    const menu = await screen.findByRole("menu", { name: /Project/ });
    await userEvent.click(await within(menu).findByRole("menuitemcheckbox", { name: /AUD/ }));
    expect(onChange).toHaveBeenLastCalledWith({ projectIds: ["prj-mkx", "prj-aud"], types: ["bug"] });
  });
});
