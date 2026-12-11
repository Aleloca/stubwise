import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Il dettaglio di un server nel formato compatto (tappa 4, Task 5): le voci
// della pagina scorrono di lato nel loro riquadro, e le azioni di un
// controllo (al passaggio sul Mac) stanno in un «⋯» da 44 px.

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
});

const part = (name: string) => screen.getByRole("region", { name });

async function open(path: string, person: string) {
  renderRoute(path, person);
  await screen.findByRole("heading", { level: 1 });
}

describe("server nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("le voci della pagina stanno in una barra che scorre dentro il suo riquadro", async () => {
    await open("/p/ACQ/servers/SRV-1", "p-roberta");
    expect(screen.getByRole("navigation", { name: /SRV-1/ })).toHaveAttribute("data-scroll-x");
  });

  it("le azioni di un controllo stanno nel «⋯»: Pause lo sospende", async () => {
    const user = userEvent.setup();
    await open("/p/ACQ/servers/SRV-1", "p-roberta");
    const check = state.serverChecks.find((c) => c.serverCode === "SRV-1" && c.enabled)!;
    const checks = part("Checks");
    expect(within(checks).queryByRole("button", { name: `Pause ${check.name}` })).toBeNull();
    await user.click(within(checks).getByRole("button", { name: `Actions for ${check.name}` }));
    const menu = await screen.findByRole("menu", { name: `Actions for ${check.name}` });
    expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: "Pause" }));
    await within(part("Checks")).findByRole("button", { name: new RegExp(`^${check.name}, Paused`) });
  });

  it("chi non gestisce il monitoraggio non ha il «⋯» dei controlli", async () => {
    await open("/p/ACQ/servers/SRV-1", "p-marco");
    expect(within(part("Checks")).queryByRole("button", { name: /^Actions for / })).toBeNull();
  });
});

describe("server largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("la barra delle voci non scorre (né taglia i bordi del fuoco) sul Mac", async () => {
    await open("/p/ACQ/servers/SRV-1", "p-roberta");
    const nav = screen.getByRole("navigation", { name: /SRV-1/ });
    expect(nav.className).not.toMatch(/(^|\s)overflow-x-auto(\s|$)/);
  });

  it("le azioni del controllo di sempre, nella riga", async () => {
    await open("/p/ACQ/servers/SRV-1", "p-roberta");
    const check = state.serverChecks.find((c) => c.serverCode === "SRV-1")!;
    expect(within(part("Checks")).getByRole("button", { name: `Delete ${check.name}` })).toBeInTheDocument();
  });
});
